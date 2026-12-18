/* طبقة Turso لخدمة الدمج — بيانات المهام + أجزاء ملفات المصادر + الفيديو الناتج (Blobs) */
const { createClient } = require("@libsql/client");
require("./env");

// عميل واحد عبر HTTP — مناسب لدوال Vercel Serverless
const client = createClient({
  url: process.env.TURSO_DATABASE_URL,
  authToken: process.env.TURSO_AUTH_TOKEN,
});

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'queued',
    progress INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    video_size INTEGER,
    duration REAL,
    resolution TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    processed_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS sources (
    job_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    kind TEXT NOT NULL,
    url TEXT,
    name TEXT,
    size INTEGER,
    mime TEXT,
    PRIMARY KEY (job_id, seq)
  )`,
  `CREATE TABLE IF NOT EXISTS source_chunks (
    job_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    chunk INTEGER NOT NULL,
    data BLOB,
    PRIMARY KEY (job_id, seq, chunk)
  )`,
  `CREATE TABLE IF NOT EXISTS output_chunks (
    job_id TEXT NOT NULL,
    chunk INTEGER NOT NULL,
    data BLOB,
    PRIMARY KEY (job_id, chunk)
  )`,
];

let schemaOnce = null;

/** إنشاء الجداول عند أول وصول — لا حاجة لأداة migrations */
function ensureSchema() {
  if (!schemaOnce) {
    schemaOnce = client
      .batch(SCHEMA.map((sql) => ({ sql, args: [] })), "write")
      .catch((err) => {
        schemaOnce = null;
        throw err;
      });
  }
  return schemaOnce;
}

function nowIso() {
  return new Date().toISOString();
}

function expiresIso() {
  return new Date(Date.now() + 24 * 3600 * 1000).toISOString();
}

async function getJob(id) {
  await ensureSchema();
  const rs = await client.execute({ sql: "SELECT * FROM jobs WHERE id = ?", args: [id] });
  return rs.rows[0] || null;
}

/** تحديث جزئي لمهمة */
async function updateJob(id, patch) {
  await ensureSchema();
  const sets = [];
  const args = [];
  for (const [k, v] of Object.entries(patch)) {
    sets.push(`${k} = ?`);
    args.push(v);
  }
  if (!sets.length) return;
  args.push(id);
  await client.execute({ sql: `UPDATE jobs SET ${sets.join(", ")} WHERE id = ?`, args });
}

async function getSources(jobId) {
  await ensureSchema();
  const rs = await client.execute({
    sql: "SELECT * FROM sources WHERE job_id = ? ORDER BY seq ASC",
    args: [jobId],
  });
  return rs.rows;
}

async function listJobs(limit = 20) {
  await ensureSchema();
  const rs = await client.execute({
    sql: "SELECT * FROM jobs ORDER BY created_at DESC, rowid DESC LIMIT ?",
    args: [limit],
  });
  return rs.rows;
}

/** حذف كل صفوف مهمة (jobs + sources + source_chunks + output_chunks) في batch واحد (مواصفة 14-5) */
async function deleteJob(id) {
  await ensureSchema();
  await client.batch(
    [
      { sql: "DELETE FROM jobs WHERE id = ?", args: [id] },
      { sql: "DELETE FROM sources WHERE job_id = ?", args: [id] },
      { sql: "DELETE FROM source_chunks WHERE job_id = ?", args: [id] },
      { sql: "DELETE FROM output_chunks WHERE job_id = ?", args: [id] },
    ],
    "write"
  );
}

/** حذف كسول للمهام المنتهية (24 ساعة) — يُنفَّذ عند كل إنشاء/دمج + نقطة cron يومية */
async function cleanupExpired() {
  await ensureSchema();
  const rs = await client.execute({
    sql: "SELECT id FROM jobs WHERE expires_at <= ?",
    args: [nowIso()],
  });
  const ids = rs.rows.map((r) => r.id);
  for (const id of ids) await deleteJob(id);
  return ids.length;
}

module.exports = {
  client,
  ensureSchema,
  nowIso,
  expiresIso,
  getJob,
  updateJob,
  getSources,
  listJobs,
  deleteJob,
  cleanupExpired,
};
