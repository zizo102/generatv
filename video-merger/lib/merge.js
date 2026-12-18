/* ============================================================================
 * محرك الدمج (مواصفة 14-4) — جودة عالية إلزامية
 * التدفق: تجهيز المصادر (تنزيل/تجميع) → فحص ffprobe → توحيد وتجميع filter_complex
 * → ترميز libx264 CRF 18 + AAC 192k + faststart → تخزين الناتج في Turso
 * التقدم: 0–40 سحب المصادر، 40–90 ترميز، 100 اكتمال
 * ========================================================================== */
const fs = require("node:fs");
const path = require("node:path");
const { pipeline } = require("node:stream/promises");
const { Readable } = require("node:stream");

const { getJob, getSources, updateJob } = require("./db");
const { saveBuffer, blobSize, iterateBlob, deleteBlob } = require("./storage");
const { probe, runFfmpeg } = require("./ffmpeg");
const LIMITS = require("./limits");

const BROWSER_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

/** تنزيل مصدر بحد حجم صارم أثناء التنزيل (عد البايتات) وإلغاء فوري عند التجاوز */
async function downloadSource(url, target, maxBytes) {
  const res = await fetch(url, {
    headers: { "User-Agent": BROWSER_UA, Accept: "video/*,*/*" },
    redirect: "follow",
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
  const declared = parseInt(res.headers.get("content-length") || "0", 10);
  if (declared > maxBytes) throw new Error(`حجم المصدر يتجاوز الحد (${LIMITS.SOURCE_MAX_MB}MB)`);
  let received = 0;
  const out = fs.createWriteStream(target);
  try {
    for await (const chunk of res.body) {
      received += chunk.length;
      if (received > maxBytes) throw new Error(`حجم المصدر يتجاوز الحد (${LIMITS.SOURCE_MAX_MB}MB) أثناء التنزيل`);
      out.write(chunk);
    }
    await new Promise((r, j) => out.end((e) => (e ? j(e) : r(null))));
  } catch (e) {
    out.destroy();
    throw e;
  }
  if (received === 0) throw new Error("المصدر فارغ (0 بايت)");
  return received;
}

/** تجميع ملف مرفوع من صفوف الأجزاء في القاعدة إلى ملف مؤقت */
async function assembleUploaded(jobId, seq, target) {
  let received = 0;
  const out = fs.createWriteStream(target);
  for await (const buf of iterateBlob("source_chunks", "job_id = ? AND seq = ?", [jobId, seq])) {
    received += buf.length;
    if (!out.write(buf)) await new Promise((r) => out.once("drain", r));
  }
  await new Promise((r, j) => out.end((e) => (e ? j(e) : r(null))));
  if (received === 0) throw new Error("الملف المرفوع فارغ — لم تُستقبل أي أجزاء");
  return received;
}

/** أبعاد الهدف: أكبر دقة بين المدخلات بحد أقصى 1920×1080 وأبعاد زوجية (مواصفة 14-4) */
function targetDimensions(widths, heights) {
  let w = Math.max(1, ...widths);
  let h = Math.max(1, ...heights);
  w = Math.min(1920, w);
  h = Math.min(1080, h);
  w = w % 2 === 0 ? w : w + 1;
  h = h % 2 === 0 ? h : h + 1;
  return { w, h };
}

/**
 * تنفيذ عملية الدمج كاملة لمهمة — متزامنة (blocking) كما تتطلب POST /process
 * تُحدَّث الحالة والتقدم في القاعدة أولًا بأول
 */
async function runMerge(jobId) {
  const job = await getJob(jobId);
  if (!job) throw new Error("مهمة غير موجودة");
  const sources = await getSources(jobId);
  if (!sources.length) throw new Error("لا توجد مصادر للمهمة");

  const workDir = path.join(process.env.MERGER_TMP_DIR || "/tmp", `merger-${jobId}`);
  fs.mkdirSync(workDir, { recursive: true });
  const localFiles = [];
  let totalDuration = 0;

  try {
    /* 1) تجهيز المصادر: تنزيل الروابط وتجميع الملفات المرفوعة (تقدم 0–40) */
    for (let i = 0; i < sources.length; i++) {
      const src = sources[i];
      const target = path.join(workDir, `source-${String(i).padStart(2, "0")}`);
      if (src.kind === "url") {
        await downloadSource(src.url, target, LIMITS.SOURCE_MAX_MB * 1024 * 1024);
      } else {
        await assembleUploaded(jobId, src.seq, target);
      }
      localFiles.push(target);
      const pct = Math.round(((i + 1) / sources.length) * 40);
      await updateJob(jobId, { progress: Math.max(job.progress || 0, pct), status: "processing" });
    }

    /* 2) فحص كل مصدر + حدود المدة الإجمالية */
    const infos = [];
    for (const f of localFiles) {
      const info = await probe(f);
      if (!info.duration || !Number.isFinite(info.duration) || info.duration <= 0) {
        throw new Error("تعذر قراءة مدة أحد المصادر — قد يكون الملف تالفًا");
      }
      infos.push(info);
    }
    totalDuration = infos.reduce((s, i) => s + i.duration, 0);
    if (totalDuration > LIMITS.MAX_TOTAL_DURATION_SEC) {
      throw new Error(`مجموع مدد المقاطع (${totalDuration.toFixed(1)} ثانية) يتجاوز الحد (${LIMITS.MAX_TOTAL_DURATION_SEC} ثانية)`);
    }

    /* 3) بناء filter_complex: توحيد الأبعاد والمعدل والصوت ثم concat */
    const { w, h } = targetDimensions(infos.map((i) => i.width), infos.map((i) => i.height));
    const filters = [];
    const labels = [];
    infos.forEach((info, i) => {
      // توحيد كل مدخل: scale إلى داخل الإطار ثم pad للوسط + fps=30 + setsar=1 + yuv420p
      filters.push(
        `[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v${i}]`
      );
      if (info.hasAudio) {
        // توحيد الصوت: 44100Hz ستيريو
        filters.push(`[${i}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`);
      } else {
        // مصدر بلا صوت؟ مسار صامت بنفس مدته بدل أن يفشل الدمج (مواصفة 14-4)
        filters.push(
          `anullsrc=channel_layout=stereo:sample_rate=44100:duration=${info.duration.toFixed(3)}[a${i}]`
        );
      }
      // مدخلات concat متداخلة لكل مقطع: فيديو المقطع i ثم صوت المقطع i (وليست مجمّعة)
      labels.push(`[v${i}]`, `[a${i}]`);
    });
    const n = infos.length;
    filters.push(`${labels.join("")}concat=n=${n}:v=1:a=1[v][a]`);

    // الناتج يُكتب إلى ملف (وليس pipe) ليعمل +faststart بشكل صحيح
    const outPath = path.join(workDir, "output.mp4");
    const args = ["-y"];
    for (const f of localFiles) args.push("-i", f);
    args.push(
      "-filter_complex",
      filters.join(";"),
      "-map",
      "[v]",
      "-map",
      "[a]",
      "-c:v",
      "libx264",
      "-preset",
      LIMITS.FFMPEG_PRESET,
      "-crf",
      "18",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-ar",
      "44100",
      "-movflags",
      "+faststart",
      "-progress",
      "pipe:1",
      "-nostats",
      outPath
    );

    /* 4) الترميز مع تقدم حقيقي (40–90) من out_time_us (مواصفة 14-4) */
    let lastPct = 40;
    await runFfmpeg(args, {
      onProgress: (outTimeUs) => {
        const ratio = totalDuration > 0 ? Math.min(1, outTimeUs / 1e6 / totalDuration) : 0;
        const pct = 40 + Math.round(ratio * 50);
        if (pct > lastPct) {
          lastPct = pct;
          // تحديث التقدم دون انتظار (لا نُسقط الترميز لو تأخرت الكتابة)
          updateJob(jobId, { progress: pct, status: "processing" }).catch(() => {});
        }
      },
    });

    /* 5) تحقق حجم الناتج ثم التخزين والفحص النهائي */
    const outSize = fs.statSync(outPath).size;
    if (outSize === 0) throw new Error("الناتج فارغ — فشل الترميز");
    if (outSize > LIMITS.OUTPUT_MAX_MB * 1024 * 1024) {
      throw new Error(`حجم الناتج (${(outSize / 1048576).toFixed(1)}MB) يتجاوز الحد (${LIMITS.OUTPUT_MAX_MB}MB)`);
    }
    const finalInfo = await probe(outPath);

    // خزّن الناتج صفوف 2MB
    const outBuf = fs.readFileSync(outPath);
    await saveBuffer("output_chunks", [jobId], 0, outBuf);

    // بعد نجاح الدمج احذف أجزاء المصادر — الناتج فقط هو المطلوب (مواصفة 14-5)
    await deleteBlob("source_chunks", "job_id = ?", [jobId]);

    await updateJob(jobId, {
      status: "done",
      progress: 100,
      video_size: outSize,
      duration: Math.round(finalInfo.duration * 10) / 10,
      resolution: `${finalInfo.width}x${finalInfo.height}`,
      processed_at: new Date().toISOString(),
    });

    return {
      size: outSize,
      duration: Math.round(finalInfo.duration * 10) / 10,
      resolution: `${finalInfo.width}x${finalInfo.height}`,
    };
  } finally {
    // لا نعتمد على نظام ملفات دائم — /tmp فقط أثناء المعالجة وننظفه دائمًا (مواصفة 14-6)
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

module.exports = { runMerge, downloadSource, assembleUploaded, targetDimensions };
