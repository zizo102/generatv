/* GET /api/cron — حذف المهام المنتهية (24 ساعة) — مجدولة يوميًا في vercel.json */
const { cleanupExpired } = require("../lib/db");
const { sendJson } = require("../lib/http");

module.exports = async (req, res) => {
  if (req.method !== "GET" && req.method !== "POST") {
    return sendJson(res, 405, { error: "الطريقة غير مسموحة" });
  }
  const removed = await cleanupExpired();
  return sendJson(res, 200, { ok: true, removed });
};
