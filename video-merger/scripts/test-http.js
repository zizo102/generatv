/* اختبار HTTP كامل ضد خادم التطوير (مواصفة 14-7):
   إنشاء مهمة من روابط → دمج → بث مع Range 206 → مهمة مختلطة (رابط + ملف مرفوع)
   → حذف → 404 → JSON تالف → قائمة فارغة → حدود العدد
   يشغَّل بعد `npm run dev` (المنفذ 3001 افتراضيًا)
*/
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const os = require("node:os");

const BASE = process.env.MERGER_TEST_BASE || "http://localhost:3001";
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "merger-http-"));
let passed = 0, failed = 0;
function check(name, cond, extra = "") {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${extra}`); }
}

async function api(pathname, method, body, headers = {}) {
  const opts = { method, headers: { ...headers } };
  if (body !== undefined) {
    if (Buffer.isBuffer(body)) { opts.body = body; opts.headers["Content-Type"] = "application/octet-stream"; }
    else { opts.body = JSON.stringify(body); opts.headers["Content-Type"] = "application/json"; }
  }
  const res = await fetch(BASE + pathname, opts);
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null;
  try { json = JSON.parse(buf.toString("utf8")); } catch {}
  return { status: res.status, headers: res.headers, buf, json };
}

function serveFile(file, port) {
  return new Promise((resolve) => {
    const data = fs.readFileSync(file);
    http
      .createServer((req, res) => {
        res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": String(data.length) });
        res.end(data);
      })
      .listen(port, () => resolve(`http://localhost:${port}/${path.basename(file)}`));
  });
}

async function main() {
  // تنظيف أي مهام سابقة حتى تكون القائمة فارغة ويمكن إعادة تشغيل الاختبار
  const preList = await api("/api/jobs", "GET");
  for (const j of preList.json.jobs || []) {
    await api(`/api/jobs/${j.jobId}`, "DELETE");
  }

  // مصادر الاختبار: فيديوهان محليان مختلفا الدقة (أحدهما بلا صوت)
  const { runFfmpeg } = require("../lib/ffmpeg");
  const a = path.join(TMP, "a.mp4"), b = path.join(TMP, "b.mp4");
  await runFfmpeg(["-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=30:duration=2", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", a]);
  await runFfmpeg(["-y", "-f", "lavfi", "-i", "smptehdbars=size=640x360:rate=30:duration=2", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", b]);
  const urlA = await serveFile(a, 3998);
  const urlB = await serveFile(b, 3999);

  console.log("== GET /api/config ==");
  const cfg = await api("/api/config");
  check("الإعدادات متاحة", cfg.status === 200 && cfg.json.maxSources === 10);

  console.log("== إنشاء مهمة من روابط → دمج ==");
  const created = await api("/api/jobs", "POST", { videos: [urlA, urlB] });
  check("201 مع jobId و processUrl", created.status === 201 && created.json.jobId && created.json.processUrl.includes(created.json.jobId));
  const jobId = created.json.jobId;
  const done = await api(`/api/jobs/${jobId}/process`, "POST");
  check("الدمج المتزامن done مع videoUrl و size و duration و resolution", done.status === 200 && done.json.status === "done" && done.json.videoUrl && done.json.size > 0 && done.json.duration > 0 && done.json.resolution === "640x360", JSON.stringify(done.json).slice(0, 200));
  const totalSize = done.json.size;

  console.log("== بث الناتج مع Range ==");
  const noRange = await api(`/api/jobs/${jobId}/video`, "GET");
  check("200 كامل بلا Range وطوله صحيح", noRange.status === 200 && noRange.buf.length === totalSize && noRange.headers.get("content-type") === "video/mp4");
  const r1 = await api(`/api/jobs/${jobId}/video`, "GET", undefined, { Range: "bytes=0-1023" });
  check("206 لأول 1024 بايت مع Content-Range", r1.status === 206 && r1.buf.length === 1024 && r1.headers.get("content-range") === `bytes 0-1023/${totalSize}`);
  const r2 = await api(`/api/jobs/${jobId}/video`, "GET", undefined, { Range: "bytes=1024-2047" });
  check("206 لمدى لاحق وبيانات مختلفة", r2.status === 206 && r2.buf.length === 1024 && !r2.buf.equals(r1.buf));
  const r3 = await api(`/api/jobs/${jobId}/video`, "GET", undefined, { Range: "bytes=-500" });
  check("206 لمدى لاحق-لاحقة (آخر 500 بايت)", r3.status === 206 && r3.buf.length === 500 && r3.headers.get("content-range") === `bytes ${totalSize - 500}-${totalSize - 1}/${totalSize}`);
  const dl = await api(`/api/jobs/${jobId}/video?download=1`, "GET");
  check("تحميل مع Content-Disposition", dl.status === 200 && /attachment/.test(dl.headers.get("content-disposition") || ""));

  console.log("== مهمة مختلطة (رابط + ملف مرفوع بأجزاء 4MB مع إعادة محاولة) ==");
  const mixed = await api("/api/jobs", "POST", {
    sources: [{ kind: "url", url: urlA }, { kind: "file", name: "b.mp4", size: fs.statSync(b).size, mime: "video/mp4" }],
  });
  check("201 بحالة uploading مع uploads[] و uploadChunkBytes", mixed.status === 201 && mixed.json.status === "uploading" && Array.isArray(mixed.json.uploads) && mixed.json.uploadChunkBytes === 4 * 1024 * 1024);
  const mJob = mixed.json.jobId;
  const chunkBytes = mixed.json.uploadChunkBytes;
  const fileBuf = fs.readFileSync(b);
  const fileUpload = mixed.json.uploads.find((u) => u.seq === 1);
  const chunks = Math.ceil(fileBuf.length / chunkBytes);
  for (let k = 0; k < chunks; k++) {
    const part = fileBuf.subarray(k * chunkBytes, Math.min(fileBuf.length, (k + 1) * chunkBytes));
    const up = await api(`${fileUpload.uploadUrl}&chunk=${k}`, "POST", part);
    check(`رفع الجزء ${k + 1}/${chunks}`, up.status === 200 && up.json.ok === true);
  }
  const mDone = await api(`/api/jobs/${mJob}/process`, "POST");
  check("الدمج المختلط done", mDone.status === 200 && mDone.json.status === "done" && mDone.json.resolution === "640x360", JSON.stringify(mDone.json).slice(0, 200));

  console.log("== الرفض والحدود ==");
  const tooMany = await api("/api/jobs", "POST", { videos: Array.from({ length: 11 }, (_, i) => `https://x/v${i}.mp4`) });
  check("رفض أكثر من 10 مقاطع برسالة عربية", tooMany.status === 400 && /10/.test(tooMany.json.error));
  const badUrl = await api("/api/jobs", "POST", { videos: ["ftp://not-http.mp4"] });
  check("رفض رابط غير http/https", badUrl.status === 400 && /http/.test(badUrl.json.error));

  console.log("== الحذف → 404 ==");
  const del = await api(`/api/jobs/${jobId}`, "DELETE");
  check("DELETE 200", del.status === 200 && del.json.ok === true);
  const gone = await api(`/api/jobs/${jobId}`, "GET");
  check("404 بعد الحذف", gone.status === 404 && gone.json.error);
  const goneVideo = await api(`/api/jobs/${jobId}/video`, "GET");
  check("404 لبث الناتج بعد الحذف", goneVideo.status === 404);

  console.log("== JSON تالف ==");
  const malformed = await fetch(`${BASE}/api/jobs`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{not json" });
  check("400 لجسم JSON تالف", malformed.status === 400);

  console.log("== تنظيف + قائمة فارغة ==");
  await api(`/api/jobs/${mJob}`, "DELETE");
  const list = await api("/api/jobs", "GET");
  check("قائمة فارغة بعد الحذف الشامل", list.status === 200 && Array.isArray(list.json.jobs) && list.json.jobs.length === 0, JSON.stringify(list.json).slice(0, 150));

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`\n== النتيجة: ${passed} ناجح / ${failed} فاشل ==`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error("فشل اختبار HTTP:", e); process.exit(1); });
