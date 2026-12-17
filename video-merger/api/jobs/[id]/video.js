/* GET /api/jobs/<id>/video — بث الناتج بدعم Range (206 + Content-Range) و ?download=1 (مواصفة 14-3/14-6) */
const { getJob } = require("../../../lib/db");
const { iterateBlob } = require("../../../lib/storage");
const { fail, corsHeaders } = require("../../../lib/http");

const ROW_BYTES = 2 * 1024 * 1024; // صفوف الـ Blob كما تُخزَّن

module.exports = async (req, res) => {
  if (req.method === "OPTIONS") {
    corsHeaders(res);
    res.statusCode = 204;
    return res.end();
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    return fail(res, 405, `الطريقة ${req.method} غير مسموحة — المسموح: GET, HEAD`);
  }

  const id = req.query?.id;
  const job = id ? await getJob(id) : null;
  if (!job) return fail(res, 404, "مهمة غير موجودة");
  if (job.status !== "done" || !job.video_size) return fail(res, 409, "الفيديو الناتج غير جاهز بعد");

  const total = job.video_size;
  const range = req.headers?.range;

  corsHeaders(res);
  res.setHeader("Content-Type", "video/mp4");
  res.setHeader("Accept-Ranges", "bytes");
  if (req.url?.includes("download=1")) {
    res.setHeader("Content-Disposition", `attachment; filename="merged-${id.slice(0, 8)}.mp4"`);
  }

  // طلب نطاق: bytes=start-end | bytes=start- | bytes=-suffix
  let start = 0;
  let end = total - 1;
  let partial = false;
  if (range) {
    const m = range.match(/^bytes=(\d*)-(\d*)$/);
    if (!m || (m[1] === "" && m[2] === "")) {
      res.setHeader("Content-Range", `bytes */${total}`);
      res.statusCode = 416;
      return res.end();
    }
    if (m[1] === "") {
      const suffix = parseInt(m[2], 10); // آخر N بايتات
      start = Math.max(0, total - suffix);
      end = total - 1;
    } else {
      start = parseInt(m[1], 10);
      end = m[2] ? Math.min(total - 1, parseInt(m[2], 10)) : total - 1;
    }
    if (start >= total || start > end) {
      res.setHeader("Content-Range", `bytes */${total}`);
      res.statusCode = 416;
      return res.end();
    }
    partial = true;
  }

  const contentLength = end - start + 1;
  res.statusCode = partial ? 206 : 200;
  if (partial) res.setHeader("Content-Range", `bytes ${start}-${end}/${total}`);
  res.setHeader("Content-Length", String(contentLength));

  if (req.method === "HEAD") return res.end();

  // بث تدفقي من صفوف الـ Blob مع تقليم أول/آخر صف حسب المدى المطلوب (مواصفة 14-6)
  try {
    let sent = 0;
    let rowIndex = -1;
    for await (const buf of iterateBlob("output_chunks", "job_id = ?", [id])) {
      rowIndex += 1;
      const rowStart = rowIndex * ROW_BYTES;
      const rowEnd = rowStart + buf.length - 1;
      if (rowEnd < start) continue; // صف قبل المدى المطلوب
      if (rowStart > end) break; // صف بعد المدى — توقف
      const s = Math.max(start, rowStart) - rowStart;
      const e = Math.min(end, rowEnd) - rowStart;
      const piece = buf.subarray(s, e + 1);
      sent += piece.length;
      if (!res.write(piece)) {
        await new Promise((r) => res.once("drain", r)); // ضغط الذاكرة: انتظر الامتصاص
      }
    }
    if (sent !== contentLength) {
      // أمان: القاعدة تخالف الحجم المسجل — نعيد الخطأ بدل إرسال ملف تالف
      if (!res.headersSent) return fail(res, 500, "عدم تطابق حجم الناتج المخزن");
    }
    res.end();
  } catch (e) {
    if (!res.headersSent) return fail(res, 500, `تعذر بث الفيديو: ${e.message}`);
    res.end();
  }
};
