/* حدود الخدمة القابلة للضبط عبر متغيرات البيئة (مواصفة 14-6) */
const int = (v, d) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : d;
};

module.exports = {
  VERSION: "2.0.0",
  MAX_SOURCES: int(process.env.MAX_SOURCES, 10),
  SOURCE_MAX_MB: int(process.env.SOURCE_MAX_MB, 200),
  OUTPUT_MAX_MB: int(process.env.OUTPUT_MAX_MB, 150),
  MAX_TOTAL_DURATION_SEC: int(process.env.MAX_TOTAL_DURATION_SEC, 600),
  FFMPEG_PRESET: process.env.FFMPEG_PRESET || "medium",
  // حد حجم الطلب في Vercel ≈ 4.5MB → أجزاء رفع ثنائية 4MB
  UPLOAD_CHUNK_BYTES: 4 * 1024 * 1024,
  // حد صف Turso — كل Blob يُقسَّم إلى صفوف 2MB ويُقرأ تدفقيًا بصفحات من 8 صفوف
  ROW_BYTES: 2 * 1024 * 1024,
  PAGE_ROWS: 8,
  // كل ملفات النتائج تُحذف تلقائيًا بعد 24 ساعة
  EXPIRE_HOURS: 24,
};
