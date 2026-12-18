/* اختبار وحدات محرك الدمج (مواصفة 14-7):
   1) يولّد فيديوهين مختلفي الدقة بـ ffmpeg (أحدهما بلا صوت)
   2) يدمجهما عبر المحرك مباشرة (رابط + ملف مرفوع عبر الأجزاء)
   3) يتحقق: اكتمال الدمج، الدقة = أكبر دقة مدخل، المدة ≈ مجموع المدد، وجود الصوت
   4) يختبر التخزين في Turso والاسترجاع بتطابق sha256 ومسار رفع الأجزاء وحدود الحجم والحذف الشامل
*/
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const os = require("node:os");

const { runFfmpeg, probe } = require("../lib/ffmpeg");
const { client, ensureSchema, nowIso, expiresIso, getJob, updateJob, deleteJob, getSources } = require("../lib/db");
const { saveBuffer, blobSize, iterateBlob } = require("../lib/storage");
const LIMITS = require("../lib/limits");
const { runMerge } = require("../lib/merge");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "merger-test-"));
let passed = 0, failed = 0;
function check(name, cond, extra = "") {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${extra}`); }
}

function sha256(buf) { return crypto.createHash("sha256").update(buf).digest("hex"); }

/** تجميع async generator إلى Buffer واحد */
async function collect(gen) {
  const parts = [];
  for await (const b of gen) parts.push(b);
  return Buffer.concat(parts);
}

/** خادم ملفات محلي صغير لاختبار مصادر الروابط */
function serveFile(file, port) {
  return new Promise((resolve) => {
    const data = fs.readFileSync(file);
    http
      .createServer((req, res) => {
        const range = req.headers.range;
        if (range) {
          const m = range.match(/bytes=(\d+)-(\d*)/);
          const s = parseInt(m[1], 10);
          const e = m[2] ? parseInt(m[2], 10) : data.length - 1;
          res.writeHead(206, { "Content-Type": "video/mp4", "Content-Range": `bytes ${s}-${e}/${data.length}`, "Content-Length": String(e - s + 1) });
          res.end(data.subarray(s, e + 1));
        } else {
          res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": String(data.length) });
          res.end(data);
        }
      })
      .listen(port, () => resolve(`http://localhost:${port}/${path.basename(file)}`));
  });
}

async function main() {
  console.log("== 1) توليد فيديوهين مختلفي الدقة بـ ffmpeg ==");
  const vidA = path.join(TMP, "a.mp4"); // 320x240 بلا صوت
  const vidB = path.join(TMP, "b.mp4"); // 640x360 مع صوت
  await runFfmpeg(["-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=30:duration=2", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", vidA]);
  await runFfmpeg(["-y", "-f", "lavfi", "-i", "smptehdbars=size=640x360:rate=30:duration=2", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", vidB]);
  const infoA = await probe(vidA);
  const infoB = await probe(vidB);
  check("توليد الفيديو أ (320x240 بلا صوت)", infoA.width === 320 && infoA.height === 240 && !infoA.hasAudio);
  check("توليد الفيديو ب (640x360 مع صوت)", infoB.width === 640 && infoB.height === 360 && infoB.hasAudio);

  console.log("== 2) اختبار مسار رفع الأجزاء: تخزين Blob متعدد الصفوف واسترجاعه بتطابق sha256 ==");
  const synthetic = crypto.randomBytes(5 * 1024 * 1024); // 5MB = 3 صفوف 2MB
  const jobUpload = "unit-upload-test";
  // محاكاة رفع عميل: جزء 4MB ثم جزء 1MB (كما يرسلها المتصفح)
  await saveBuffer("source_chunks", [jobUpload, 0], 0, synthetic.subarray(0, 4 * 1024 * 1024)); // صفوف 0-1
  await saveBuffer("source_chunks", [jobUpload, 0], 2, synthetic.subarray(4 * 1024 * 1024)); // الصف 2
  const reassembled = await collect(iterateBlob("source_chunks", "job_id = ? AND seq = ?", [jobUpload, 0]));
  check("استرجاع Blob 5MB متعدد الصفوف بتطابق sha256", reassembled.length === synthetic.length && sha256(reassembled) === sha256(synthetic));
  const sizeOnDb = await blobSize("source_chunks", "job_id = ? AND seq = ?", [jobUpload, 0]);
  check("blobSize يطابق الحجم", sizeOnDb === synthetic.length, `(الفعلي ${sizeOnDb})`);
  await deleteJob(jobUpload);
  const afterDel = await blobSize("source_chunks", "job_id = ?", [jobUpload]);
  check("الحذف الشامل للصفوف", afterDel === 0);

  console.log("== 3) دمج حقيقي عبر المحرك (رابط + ملف مرفوع) ==");
  const urlA = await serveFile(vidA, 3997);
  const jobId = "unit-merge-test";
  await ensureSchema();
  await client.batch(
    [
      { sql: "INSERT OR REPLACE INTO jobs (id, status, progress, created_at, expires_at) VALUES (?, 'queued', 0, ?, ?)", args: [jobId, nowIso(), expiresIso()] },
      { sql: "INSERT OR REPLACE INTO sources (job_id, seq, kind, url, name, size, mime) VALUES (?, 0, 'url', ?, NULL, NULL, NULL)", args: [jobId, urlA] },
      { sql: "INSERT OR REPLACE INTO sources (job_id, seq, kind, url, name, size, mime) VALUES (?, 1, 'file', NULL, 'b.mp4', ?, 'video/mp4')", args: [jobId, fs.statSync(vidB).size] },
    ],
    "write"
  );
  // ملف ب مرفوع عبر مسار الأجزاء
  const bufB = fs.readFileSync(vidB);
  await saveBuffer("source_chunks", [jobId, 1], 0, bufB);

  const result = await runMerge(jobId);
  const job = await getJob(jobId);
  check("اكتمال الدمج (done)", job.status === "done");
  check("الدقة = أكبر دقة مدخل (640x360)", result.resolution === "640x360", `(الفعلي ${result.resolution})`);
  const expectedDur = infoA.duration + infoB.duration;
  check(`المدة ≈ مجموع المدد (${expectedDur.toFixed(1)}ث)`, Math.abs(result.duration - expectedDur) < 0.8, `(الفعلي ${result.duration})`);

  // استرجاع الناتج من القاعدة وفحصه بـ ffprobe (وجود الصوت + sha256 ثابت عبر قراءتين)
  const out1 = await collect(iterateBlob("output_chunks", "job_id = ?", [jobId]));
  const out2 = await collect(iterateBlob("output_chunks", "job_id = ?", [jobId]));
  check("استرجاع الناتج من Turso بتطابق sha256 عبر قراءتين", out1.length === result.size && sha256(out1) === sha256(out2));
  const outPath = path.join(TMP, "out.mp4");
  fs.writeFileSync(outPath, out1);
  const outInfo = await probe(outPath);
  check("الناتج يحتوي مسار صوت (المصدر الصامت عُوّض بمسار صامت)", outInfo.hasAudio, "لا صوت في الناتج");
  check("حجم الناتج ضمن الحد", result.size <= LIMITS.OUTPUT_MAX_MB * 1024 * 1024);

  console.log("== 4) الحذف الشامل للمهمة ==");
  await deleteJob(jobId);
  const rows = await client.execute({ sql: "SELECT (SELECT COUNT(*) FROM jobs WHERE id=?) a, (SELECT COUNT(*) FROM sources WHERE job_id=?) b, (SELECT COUNT(*) FROM source_chunks WHERE job_id=?) c, (SELECT COUNT(*) FROM output_chunks WHERE job_id=?) d", args: [jobId, jobId, jobId, jobId] });
  const r = rows.rows[0];
  check("حذف كل الصفوف في الجداول الأربعة", Number(r.a) + Number(r.b) + Number(r.c) + Number(r.d) === 0);

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n== النتيجة: ${passed} ناجح / ${failed} فاشل ==`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error("فشل اختبار الوحدات:", e); process.exit(1); });
