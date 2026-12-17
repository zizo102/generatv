/* تخزين Blobs داخل Turso — تقسيم إلى صفوف 2MB وقراءة تدفقية بصفحات (مواصفة 14-5) */
const { client, ensureSchema } = require("./db");
const { ROW_BYTES, PAGE_ROWS } = require("./limits");

/**
 * حفظ مصفوفة بايتات كصفوف 2MB — rowStart هو رقم الصف الأول
 * (رفع العميل بأجزاء 4MB = صفّان لكل جزء، محاذاة دائمة)
 */
async function saveBuffer(table, rowKeys, rowStart, buf) {
  await ensureSchema();
  const keyCols = table === "source_chunks" ? ["job_id", "seq", "chunk"] : ["job_id", "chunk"];
  const statements = [];
  const rows = Math.max(1, Math.ceil(buf.length / ROW_BYTES));
  for (let i = 0; i < rows; i++) {
    const data = buf.subarray(i * ROW_BYTES, Math.min(buf.length, (i + 1) * ROW_BYTES));
    const args = [...rowKeys, rowStart + i, Buffer.from(data)];
    statements.push({
      sql: `INSERT OR REPLACE INTO ${table} (${keyCols.join(", ")}, data) VALUES (${keyCols.map(() => "?").join(", ")}, ?)`,
      args,
    });
  }
  await client.batch(statements, "write");
  return rows;
}

/** مجموع حجم Blob بالبايتات (LENGTH على BLOB تعطي عدد البايتات) */
async function blobSize(table, where, args) {
  await ensureSchema();
  const rs = await client.execute({
    sql: `SELECT COALESCE(SUM(LENGTH(data)), 0) AS n FROM ${table} WHERE ${where}`,
    args,
  });
  return Number(rs.rows[0]?.n ?? 0);
}

/** قراءة Blob تدفقيًا صفحات من PAGE_ROWS صفوف — async generator للبث بذاكرة محدودة */
async function* iterateBlob(table, where, args, orderCol = "chunk") {
  await ensureSchema();
  let offset = 0;
  while (true) {
    const rs = await client.execute({
      sql: `SELECT data FROM ${table} WHERE ${where} ORDER BY ${orderCol} ASC LIMIT ? OFFSET ?`,
      args: [...args, PAGE_ROWS, offset],
    });
    if (!rs.rows.length) break;
    for (const row of rs.rows) {
      yield Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
    }
    if (rs.rows.length < PAGE_ROWS) break;
    offset += PAGE_ROWS;
  }
}

/** حذف صفوف Blob حسب شرط */
async function deleteBlob(table, where, args) {
  await ensureSchema();
  await client.execute({ sql: `DELETE FROM ${table} WHERE ${where}`, args });
}

module.exports = { saveBuffer, blobSize, iterateBlob, deleteBlob, ROW_BYTES };
