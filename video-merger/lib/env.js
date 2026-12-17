/* تحميل .env يدويًا (Node خالص بلا مكتبات) — لا يتعارض مع متغيرات Vercel الفعلية */
const fs = require("node:fs");
const path = require("node:path");

function loadEnv() {
  const envPath = path.join(__dirname, "..", ".env");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const key = m[1];
    let value = m[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    // لا نتجاوز متغيرات البيئة الفعلية أبدًا
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadEnv();

module.exports = { loadEnv };
