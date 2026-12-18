/* POST /api/jobs — إنشاء مهمة دمج (مواصفة 14-3) + GET قائمة المهام */
const { randomUUID } = require("node:crypto");
const { client, ensureSchema, nowIso, expiresIso, cleanupExpired, listJobs } = require("../lib/db");
const { sendJson, fail, readJson } = require("../lib/http");
const LIMITS = require("../lib/limits");

const VIDEO_EXT = /\.(mp4|mov|webm|mkv|avi|m4v|mpg|3gp)$/i;

module.exports = async (req, res) => {
  if (req.method === "OPTIONS") return sendJson(res, 204, {});
  if (req.method === "GET") {
    const jobs = await listJobs(20);
    return sendJson(res, 200, {
      jobs: jobs.map((j) => ({
        jobId: j.id,
        status: j.status,
        progress: j.progress,
        size: j.video_size,
        duration: j.duration,
        resolution: j.resolution,
        error: j.error || undefined,
        expiresAt: j.expires_at,
      })),
    });
  }
  if (req.method !== "POST") return fail(res, 405, `الطريقة ${req.method} غير مسموحة — المسموح: POST, GET`);

  let body;
  try {
    body = await readJson(req);
  } catch {
    return fail(res, 400, "جسم الطلب ليس JSON صالحًا");
  }
  if (!body || typeof body !== "object") return fail(res, 400, "جسم الطلب مطلوب");

  // الشكل المقبول: {"videos": [روابط]} أو {"sources": [{kind:"url"|"file", ...}]}
  let sources = [];
  if (Array.isArray(body.videos)) {
    for (const url of body.videos) {
      if (typeof url !== "string" || !/^https?:\/\/.+/i.test(url)) {
        return fail(res, 400, "كل عنصر في videos يجب أن يكون رابط http/https مباشرًا");
      }
      sources.push({ kind: "url", url });
    }
  } else if (Array.isArray(body.sources)) {
    for (const s of body.sources) {
      if (!s || typeof s !== "object") return fail(res, 400, "عناصر sources غير صالحة");
      if (s.kind === "url") {
        if (typeof s.url !== "string" || !/^https?:\/\/.+/i.test(s.url)) {
          return fail(res, 400, "روابط المصادر يجب أن تكون http/https مباشرة");
        }
        sources.push({ kind: "url", url: s.url });
      } else if (s.kind === "file") {
        if (!s.name || !VIDEO_EXT.test(s.name)) {
          return fail(res, 400, "نوع الملف غير مدعوم — الامتدادات المسموحة: mp4/mov/webm/mkv/avi/m4v/mpg/3gp");
        }
        const size = Number(s.size || 0);
        if (!Number.isFinite(size) || size <= 0) return fail(res, 400, "حجم الملف مطلوب لكل مصدر ملف");
        if (size > LIMITS.SOURCE_MAX_MB * 1024 * 1024) {
          return fail(res, 413, `حجم الملف يتجاوز الحد (${LIMITS.SOURCE_MAX_MB}MB لكل مصدر)`);
        }
        sources.push({ kind: "file", name: s.name, size, mime: s.mime || "video/mp4" });
      } else {
        return fail(res, 400, "kind يجب أن يكون url أو file");
      }
    }
  } else {
    return fail(res, 400, 'الجسم يجب أن يحتوي "videos" (مصفوفة روابط) أو "sources" (مصفوفة مصادر)');
  }

  // حدود العدد
  if (sources.length < 1) return fail(res, 400, "أضف مصدرًا واحدًا على الأقل");
  if (sources.length > LIMITS.MAX_SOURCES) {
    return fail(res, 400, `أقصى عدد مقاطع للدمج هو ${LIMITS.MAX_SOURCES}`);
  }

  // تنظيف كسول للمهام المنتهية قبل الإنشاء (مواصفة 14-5)
  await cleanupExpired().catch(() => {});

  const jobId = randomUUID();
  const hasFiles = sources.some((s) => s.kind === "file");
  const status = hasFiles ? "uploading" : "queued";
  await ensureSchema();
  await client.execute({
    sql: "INSERT INTO jobs (id, status, progress, created_at, expires_at) VALUES (?, ?, 0, ?, ?)",
    args: [jobId, status, nowIso(), expiresIso()],
  });
  const rows = [];
  sources.forEach((s, i) => {
    rows.push({
      sql: "INSERT INTO sources (job_id, seq, kind, url, name, size, mime) VALUES (?, ?, ?, ?, ?, ?, ?)",
      args: [jobId, i, s.kind, s.url ?? null, s.name ?? null, s.size ?? null, s.mime ?? null],
    });
  });
  await client.batch(rows, "write");

  const origin = `https://${req.headers?.host || "localhost"}`;
  const uploads = sources
    .map((s, i) => (s.kind === "file" ? { seq: i, uploadUrl: `/api/upload?job=${jobId}&seq=${i}` } : null))
    .filter(Boolean);

  return sendJson(res, 201, {
    jobId,
    status,
    statusUrl: `/api/jobs/${jobId}`,
    processUrl: `/api/jobs/${jobId}/process`,
    expiresAt: expiresIso(),
    ...(uploads.length ? { uploads, uploadChunkBytes: LIMITS.UPLOAD_CHUNK_BYTES } : {}),
  });
};
