/* POST /api/upload?job=<id>&seq=<n>&chunk=<k> — رفع أجزاء الملفات (ثنائي ≤4MB) */
const { getJob, updateJob, getSources } = require("../lib/db");
const { saveBuffer, blobSize } = require("../lib/storage");
const { sendJson, fail, readBody } = require("../lib/http");
const LIMITS = require("../lib/limits");

module.exports = async (req, res) => {
  if (req.method === "OPTIONS") return sendJson(res, 204, {});
  if (req.method !== "POST") return fail(res, 405, `الطريقة ${req.method} غير مسموحة — المسموح: POST`);

  const jobId = req.query?.job;
  const seq = parseInt(req.query?.seq ?? "", 10);
  const chunk = parseInt(req.query?.chunk ?? "", 10);
  if (!jobId || !Number.isInteger(seq) || seq < 0 || !Number.isInteger(chunk) || chunk < 0) {
    return fail(res, 400, "معطيات الرفع ناقصة: job و seq و chunk مطلوبة");
  }

  const job = await getJob(jobId);
  if (!job) return fail(res, 404, "مهمة غير موجودة");

  const sources = await getSources(jobId);
  const src = sources.find((s) => s.seq === seq);
  if (!src || src.kind !== "file") return fail(res, 400, "الترتيب المطلوب ليس مصدر ملف");

  const body = await readBody(req);
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), "binary");
  if (!buf.length) return fail(res, 400, "جسم الطلب فارغ");
  if (buf.length > 4 * 1024 * 1024 + 1024) {
    return fail(res, 413, "حجم الجزء يتجاوز 4MB");
  }

  // كل جزء 4MB من العميل = صفّا Blob سعة 2MB لكل منهما (محاذاة دائمة)
  const rowStart = Math.floor((chunk * LIMITS.UPLOAD_CHUNK_BYTES) / LIMITS.ROW_BYTES);
  await saveBuffer("source_chunks", [jobId, seq], rowStart, buf);

  // تحقق الحجم التراكمي للمصدر بعد هذا الجزء
  const total = await blobSize("source_chunks", "job_id = ? AND seq = ?", [jobId, seq]);
  const declared = src.size ?? 0;
  if (declared && total > declared + LIMITS.ROW_BYTES) {
    return fail(res, 413, `حجم الملف المستلم يتجاوز المعلن (${declared} بايت)`);
  }
  if (total > LIMITS.SOURCE_MAX_MB * 1024 * 1024) {
    await updateJob(jobId, { status: "failed", error: `حجم الملف يتجاوز الحد (${LIMITS.SOURCE_MAX_MB}MB)` });
    return fail(res, 413, `حجم الملف يتجاوز الحد (${LIMITS.SOURCE_MAX_MB}MB)`);
  }

  return sendJson(res, 200, { ok: true, received: buf.length, total, declared: declared || undefined });
};
