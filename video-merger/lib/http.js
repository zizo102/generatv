/* أدوات HTTP مشتركة — استجابات JSON موحدة والأخطاء بصيغة {error:"..."} مع CORS مفتوح */
const LIMITS = require("./limits");

function corsHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Content-Type, Authorization, Range, Accept, X-Requested-With"
  );
  res.setHeader("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges, Content-Length, Content-Disposition");
}

function sendJson(res, status, body) {
  corsHeaders(res);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

/** خطأ بصيغة موحدة (مواصفة 14-3) */
function fail(res, status, message) {
  sendJson(res, status, { error: message });
}

/** قراءة جسم الطلب الخام — في Vercel قد يكون مفروغًا مسبقًا في req.body */
async function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    return req.body;
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

/** قراءة جسم JSON مع تحقق */
async function readJson(req) {
  const raw = await readBody(req);
  if (Buffer.isBuffer(raw)) return JSON.parse(raw.toString("utf8") || "null");
  if (typeof raw === "string") return JSON.parse(raw || "null");
  return raw;
}

/** رفض الطرق غير المسموحة (405) */
function methodNotAllowed(req, res, allowed) {
  fail(res, 405, `الطريقة ${req.method} غير مسموحة — المسموح: ${allowed}`);
}

module.exports = { corsHeaders, sendJson, fail, readBody, readJson, methodNotAllowed, LIMITS };
