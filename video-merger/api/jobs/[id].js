/* GET /api/jobs/<id> — الحالة والتقدم والرابط عند الاكتمال | DELETE — حذف فوري شامل */
const { getJob, deleteJob } = require("../../lib/db");
const { sendJson, fail } = require("../../lib/http");

/** الروابط تُعاد مطلقة من host الطلب (كما تتطلب مواصفة 7.1) — MERGER_PUBLIC_BASE يتجاوزها للنشر خلف وكيل */
function absBase(req) {
  if (process.env.MERGER_PUBLIC_BASE) return process.env.MERGER_PUBLIC_BASE.replace(/\/+$/, "");
  const host = (req.headers && req.headers.host) || "localhost:3000";
  const proto =
    (req.headers && req.headers["x-forwarded-proto"]) ||
    (String(host).includes("localhost") || String(host).includes("127.0.0.1") ? "http" : "https");
  return `${proto}://${host}`;
}

module.exports = async (req, res) => {
  if (req.method === "OPTIONS") return sendJson(res, 204, {});
  const id = req.query?.id;
  if (!id) return fail(res, 400, "معرّف المهمة مطلوب");

  const job = await getJob(id);
  if (!job) return fail(res, 404, "مهمة غير موجودة");

  if (req.method === "GET") {
    const done = job.status === "done";
    // ملاحظة مواصفة 7.2: قد يأتي error بلا status — هنا نضبط الحالة صراحة دائمًا
    return sendJson(res, 200, {
      jobId: job.id,
      status: job.status,
      progress: job.progress || 0,
      ...(done
        ? {
            videoUrl: `${absBase(req)}/api/jobs/${job.id}/video`,
            downloadUrl: `${absBase(req)}/api/jobs/${job.id}/video?download=1`,
            size: job.video_size,
            duration: job.duration,
            resolution: job.resolution,
          }
        : {}),
      ...(job.error ? { error: job.error } : {}),
      expiresAt: job.expires_at,
    });
  }

  if (req.method === "DELETE") {
    // حذف فوري شامل: jobs + sources + source_chunks + output_chunks في batch واحد
    await deleteJob(id);
    return sendJson(res, 200, { ok: true, deleted: id });
  }

  return fail(res, 405, `الطريقة ${req.method} غير مسموحة — المسموح: GET, DELETE`);
};
