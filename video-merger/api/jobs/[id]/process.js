/* POST /api/jobs/<id>/process — تنفيذ الدمج كاملًا (متزامن) → رابط الفيديو النهائي (مواصفة 14-3) */
const { client, getJob, getSources, updateJob } = require("../../../lib/db");
const { runMerge } = require("../../../lib/merge");
const { sendJson, fail } = require("../../../lib/http");

/** الروابط تُعاد مطلقة من host الطلب */
function absBase(req) {
  const host = (req.headers && req.headers.host) || "localhost:3000";
  const proto =
    (req.headers && req.headers["x-forwarded-proto"]) ||
    (String(host).includes("localhost") || String(host).includes("127.0.0.1") ? "http" : "https");
  return `${proto}://${host}`;
}

module.exports = async (req, res) => {
  if (req.method === "OPTIONS") return sendJson(res, 204, {});
  if (req.method !== "POST") return fail(res, 405, `الطريقة ${req.method} غير مسموحة — المسموح: POST`);

  const id = req.query?.id;
  if (!id) return fail(res, 400, "معرّف المهمة مطلوب");

  const job = await getJob(id);
  if (!job) return fail(res, 404, "مهمة غير موجودة");

  // مهمة مكتملة → النتيجة مباشرة
  if (job.status === "done") {
    return sendJson(res, 200, {
      status: "done",
      videoUrl: `${absBase(req)}/api/jobs/${id}/video`,
      downloadUrl: `${absBase(req)}/api/jobs/${id}/video?download=1`,
      size: job.video_size,
      duration: job.duration,
      resolution: job.resolution,
      expiresAt: job.expires_at,
    });
  }

  // المطالبة الذرية بحالة المعالجة حتى لا يتزامن تنفيذان
  if (job.status !== "processing") {
    const claim = await client.execute({
      sql: "UPDATE jobs SET status = 'processing', progress = 5, processed_at = ? WHERE id = ? AND status != 'processing'",
      args: [new Date().toISOString(), id],
    });
    if (claim.rowsAffected === 0) {
      // سبقنا إليها طلب آخر → 202 مع الحالة الراهنة
      const current = await getJob(id);
      return sendJson(res, 202, { status: current.status, progress: current.progress || 0 });
    }
  } else {
    return sendJson(res, 202, { status: "processing", progress: job.progress || 0 });
  }

  // التحقق من اكتمال رفع ملفات المصادر قبل البدء
  const sources = await getSources(id);

  try {
    const result = await runMerge(id);
    return sendJson(res, 200, {
      status: "done",
      videoUrl: `${absBase(req)}/api/jobs/${id}/video`,
      downloadUrl: `${absBase(req)}/api/jobs/${id}/video?download=1`,
      size: result.size,
      duration: result.duration,
      resolution: result.resolution,
      expiresAt: (await getJob(id)).expires_at,
    });
  } catch (e) {
    // أي فشل → حالة failed برسالة عربية واضحة (مواصفة 14-3)
    await updateJob(id, { status: "failed", error: e.message, progress: 100 });
    return sendJson(res, 500, { error: e.message });
  }
};
