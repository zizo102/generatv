/* GET /api/config — حدود الخدمة الحالية + version (تُستخدم لفحص الجهوزية) */
const { sendJson } = require("../lib/http");
const LIMITS = require("../lib/limits");

module.exports = async (req, res) => {
  if (req.method === "OPTIONS") return sendJson(res, 204, {});
  if (req.method !== "GET") return sendJson(res, 405, { error: "الطريقة غير مسموحة — المسموح: GET" });
  return sendJson(res, 200, {
    version: LIMITS.VERSION,
    maxSources: LIMITS.MAX_SOURCES,
    sourceMaxBytes: LIMITS.SOURCE_MAX_MB * 1024 * 1024,
    outputMaxBytes: LIMITS.OUTPUT_MAX_MB * 1024 * 1024,
    maxTotalDurationSec: LIMITS.MAX_TOTAL_DURATION_SEC,
    uploadChunkBytes: LIMITS.UPLOAD_CHUNK_BYTES,
    expiresHours: LIMITS.EXPIRE_HOURS,
  });
};
