import { createClient, type Client, type InValue } from "@libsql/client";

/* ============================================================================
 * طبقة Turso (libSQL عبر HTTP) — إلزامية للتوافق مع Vercel Serverless
 * - عميل واحد لكل عملية
 * - ensureSchema تنشئ الجداول عند أول وصول (CREATE TABLE IF NOT EXISTS) فلا حاجة لأداة migrations
 * - dbHealthy تفحص الاتصال بـ SELECT 1
 * ========================================================================== */

const SCHEMA: string[] = [
  `CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,                -- UUID نولّده نحن (task_id الذي يراه العميل)
    provider TEXT,                      -- kie | cometapi | merger
    provider_task_id TEXT,              -- معرّف المهمة لدى المزود/الخدمة
    key_id TEXT,                        -- آخر مفتاح استُخدم
    model TEXT NOT NULL,
    type TEXT NOT NULL,                 -- image | video | merge
    prompt TEXT DEFAULT '',
    params_json TEXT DEFAULT '{}',      -- كل معطيات الطلب الأصلية (لإعادة الإنشاء عند التبديل)
    status TEXT NOT NULL,               -- pending | processing | completed | failed
    progress INTEGER DEFAULT 0,        -- 0..100
    result_urls_json TEXT,             -- JSON array لروابط النتائج
    error_message TEXT,
    attempts_json TEXT DEFAULT '[]',    -- سجل كل المحاولات: {provider,keyId,keyLabel,ok,errorClass,error,at}
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    completed_at TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS api_keys (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,             -- kie | cometapi
    label TEXT DEFAULT '',
    api_key TEXT NOT NULL,
    status TEXT DEFAULT 'active',       -- active | exhausted | disabled
    usage_count INTEGER DEFAULT 0,
    success_count INTEGER DEFAULT 0,
    fail_count INTEGER DEFAULT 0,
    last_used_at TEXT,
    last_checked_at TEXT,
    last_error TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )`,
];

/** عنوان القاعدة — في الإنتاج يجب Turso عبر HTTP (لا ملفات محلية على Vercel) */
function resolveDatabaseUrl(): string {
  const url = process.env.TURSO_DATABASE_URL;
  if (url) return url;
  // راحة التطوير المحلي فقط: ملف مؤقت عندما لا توجد متغيرات Turso
  if (process.env.NODE_ENV !== "production") return "file:./local-dev.db";
  throw new Error("متغيرا TURSO_DATABASE_URL و TURSO_AUTH_TOKEN مطلوبان في الإنتاج");
}

let _client: Client | null = null;

/** عميل واحد لكل عملية (مواصفة 3) */
export function db(): Client {
  if (!_client) {
    _client = createClient({
      url: resolveDatabaseUrl(),
      authToken: process.env.TURSO_AUTH_TOKEN || undefined,
    });
  }
  return _client;
}

let _schemaOnce: Promise<void> | null = null;

/** إنشاء الجداول عند أول وصول — آمن للتكرار */
export async function ensureSchema(): Promise<void> {
  if (!_schemaOnce) {
    _schemaOnce = db()
      .batch(SCHEMA.map((sql) => ({ sql, args: [] })), "write")
      .then(() => undefined)
      .catch((err) => {
        _schemaOnce = null; // اسمح بإعادة المحاولة عند فشل مؤقت
        throw err;
      });
  }
  return _schemaOnce;
}

/** فحص حيوية الاتصال */
export async function dbHealthy(): Promise<boolean> {
  try {
    await db().execute("SELECT 1");
    return true;
  } catch {
    return false;
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}

/* ------------------------------ المهام ------------------------------ */

export type TaskStatus = "pending" | "processing" | "completed" | "failed";
export type TaskType = "image" | "video" | "merge";

export interface TaskRecord {
  id: string;
  provider: string | null;
  providerTaskId: string | null;
  keyId: string | null;
  model: string;
  type: TaskType;
  prompt: string;
  paramsJson: string;
  status: TaskStatus;
  progress: number;
  resultUrls: string[];
  errorMessage: string | null;
  attempts: unknown[];
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

function tryJson(value: unknown, fallback: unknown): unknown {
  try {
    return JSON.parse(String(value));
  } catch {
    return fallback;
  }
}

function rowToTask(r: Record<string, unknown>): TaskRecord {
  return {
    id: String(r.id),
    provider: (r.provider as string) ?? null,
    providerTaskId: (r.provider_task_id as string) ?? null,
    keyId: (r.key_id as string) ?? null,
    model: String(r.model ?? ""),
    type: (r.type as TaskType) ?? "image",
    prompt: String(r.prompt ?? ""),
    paramsJson: String(r.params_json ?? "{}"),
    status: (r.status as TaskStatus) ?? "pending",
    progress: Number(r.progress ?? 0),
    resultUrls: Array.isArray(tryJson(r.result_urls_json, [])) ? (tryJson(r.result_urls_json, []) as string[]) : [],
    errorMessage: (r.error_message as string) ?? null,
    attempts: Array.isArray(tryJson(r.attempts_json, [])) ? (tryJson(r.attempts_json, []) as unknown[]) : [],
    createdAt: String(r.created_at ?? ""),
    updatedAt: String(r.updated_at ?? ""),
    completedAt: (r.completed_at as string) ?? null,
  };
}

const TASK_COLS =
  "id, provider, provider_task_id, key_id, model, type, prompt, params_json, status, progress, result_urls_json, error_message, attempts_json, created_at, updated_at, completed_at";

/** تسجيل مهمة جديدة — يُستدعى قبل أي نداء خارجي حتى تبقى المهمة قابلة للتتبع (مواصفة 6.3) */
export async function insertTask(t: {
  id: string;
  provider: string | null;
  model: string;
  type: TaskType;
  prompt: string;
  paramsJson: string;
  status: TaskStatus;
}): Promise<void> {
  await ensureSchema();
  await db().execute({
    sql: `INSERT INTO tasks (id, provider, provider_task_id, key_id, model, type, prompt, params_json, status, progress, attempts_json, created_at, updated_at)
          VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, 0, '[]', ?, ?)`,
    args: [t.id, t.provider, t.model, t.type, t.prompt, t.paramsJson, t.status, nowIso(), nowIso()],
  });
}

export async function getTask(id: string): Promise<TaskRecord | null> {
  await ensureSchema();
  const rs = await db().execute({ sql: `SELECT ${TASK_COLS} FROM tasks WHERE id = ?`, args: [id] });
  return rs.rows[0] ? rowToTask(rs.rows[0] as Record<string, unknown>) : null;
}

/** تحديث جزئي — يضيف المحاولات إلى السجل ويضبط completed_at تلقائيًا عند الحالة النهائية (مواصفة 3) */
export async function updateTask(
  id: string,
  patch: Partial<Pick<TaskRecord, "provider" | "providerTaskId" | "keyId" | "status" | "progress" | "resultUrls" | "errorMessage">> & {
    attempts?: unknown[];
  }
): Promise<void> {
  await ensureSchema();
  const sets: string[] = [];
  const args: InValue[] = [];
  if (patch.provider !== undefined) { sets.push("provider = ?"); args.push(patch.provider); }
  if (patch.providerTaskId !== undefined) { sets.push("provider_task_id = ?"); args.push(patch.providerTaskId); }
  if (patch.keyId !== undefined) { sets.push("key_id = ?"); args.push(patch.keyId); }
  if (patch.status !== undefined) { sets.push("status = ?"); args.push(patch.status); }
  if (patch.progress !== undefined) { sets.push("progress = ?"); args.push(patch.progress); }
  if (patch.resultUrls !== undefined) { sets.push("result_urls_json = ?"); args.push(JSON.stringify(patch.resultUrls)); }
  if (patch.errorMessage !== undefined) { sets.push("error_message = ?"); args.push(patch.errorMessage); }
  if (patch.attempts !== undefined) { sets.push("attempts_json = ?"); args.push(JSON.stringify(patch.attempts)); }
  sets.push("updated_at = ?");
  args.push(nowIso());
  // الحالات النهائية تضبط completed_at تلقائيًا
  if (patch.status === "completed" || patch.status === "failed") {
    sets.push("completed_at = ?");
    args.push(nowIso());
  }
  args.push(id);
  await db().execute({ sql: `UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`, args });
}

export async function listRecentTasks(
  limit = 10,
  filter: { type?: string; status?: string } = {}
): Promise<TaskRecord[]> {
  await ensureSchema();
  const conds: string[] = [];
  const args: InValue[] = [];
  if (filter.type) { conds.push("type = ?"); args.push(filter.type); }
  if (filter.status) { conds.push("status = ?"); args.push(filter.status); }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  args.push(limit);
  const rs = await db().execute({
    sql: `SELECT ${TASK_COLS} FROM tasks ${where} ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    args,
  });
  return rs.rows.map((r) => rowToTask(r as Record<string, unknown>));
}

/** إحصائيات المهام: إجمالي/مكتملة/فاشلة/جارية (pending + processing) */
export async function taskStats(): Promise<{ total: number; completed: number; failed: number; processing: number }> {
  await ensureSchema();
  const rs = await db().execute(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
            SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
            SUM(CASE WHEN status IN ('pending','processing') THEN 1 ELSE 0 END) AS processing
     FROM tasks`
  );
  const r = (rs.rows[0] ?? {}) as Record<string, unknown>;
  return {
    total: Number(r.total ?? 0),
    completed: Number(r.completed ?? 0),
    failed: Number(r.failed ?? 0),
    processing: Number(r.processing ?? 0),
  };
}
