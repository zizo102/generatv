import { randomUUID } from "node:crypto";
import type { InValue } from "@libsql/client";
import { db, ensureSchema, nowIso } from "./turso";
import type { ProviderId } from "./models";

/* ============================================================================
 * نظام المفاتيح المتسلسلة — قلب المشروع (مواصفة 4)
 * - الترتيب تسلسلي صارم بترتيب الإضافة (created_at ASC, id ASC) — لا round-robin
 * - المفتاح المستنزف يبقى في القائمة والقاعدة — الاستثناء الوحيد التعطيل اليدوي
 * ========================================================================== */

export interface ApiKeyRecord {
  id: string;
  provider: ProviderId;
  label: string;
  apiKey: string;
  status: "active" | "exhausted" | "disabled";
  usageCount: number;
  successCount: number;
  failCount: number;
  lastUsedAt: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  createdAt: string;
}

function rowToKey(r: Record<string, unknown>): ApiKeyRecord {
  return {
    id: String(r.id),
    provider: (r.provider as ProviderId) ?? "kie",
    label: String(r.label ?? ""),
    apiKey: String(r.api_key ?? ""),
    status: (r.status as ApiKeyRecord["status"]) ?? "active",
    usageCount: Number(r.usage_count ?? 0),
    successCount: Number(r.success_count ?? 0),
    failCount: Number(r.fail_count ?? 0),
    lastUsedAt: (r.last_used_at as string) ?? null,
    lastCheckedAt: (r.last_checked_at as string) ?? null,
    lastError: (r.last_error as string) ?? null,
    createdAt: String(r.created_at ?? ""),
  };
}

/** مقنّع المفتاح — لا يُعاد المفتاح الكامل في أي استجابة أو سجل أبدًا (مواصفة 4.4 والقاعدة 9) */
export function maskKey(key: string): string {
  if (key.length >= 14) return `${key.slice(0, 7)}••••••••${key.slice(-4)}`;
  return `${key.slice(0, 3)}••••`;
}

/**
 * تجلب كل المفاتيح غير المعطّلة لهذه المزودات بهذا الترتيب بالضبط (مواصفة 4.1):
 * أول مفتاح أُضيف يُجرَّب أولًا ثم التالي — المستنزف يبقى والاستثناء الوحيد disabled
 */
export async function getKeyPool(providers: ProviderId[]): Promise<ApiKeyRecord[]> {
  await ensureSchema();
  const placeholders = providers.map(() => "?").join(", ");
  const rs = await db().execute({
    sql: `SELECT * FROM api_keys WHERE status != 'disabled' AND provider IN (${placeholders})
          ORDER BY created_at ASC, id ASC`,
    args: providers as InValue[],
  });
  return rs.rows.map((r) => rowToKey(r as Record<string, unknown>));
}

export async function listKeys(): Promise<ApiKeyRecord[]> {
  await ensureSchema();
  const rs = await db().execute(`SELECT * FROM api_keys ORDER BY created_at ASC, id ASC`);
  return rs.rows.map((r) => rowToKey(r as Record<string, unknown>));
}

export async function getKeyById(id: string): Promise<ApiKeyRecord | null> {
  await ensureSchema();
  const rs = await db().execute({ sql: `SELECT * FROM api_keys WHERE id = ?`, args: [id] });
  return rs.rows[0] ? rowToKey(rs.rows[0] as Record<string, unknown>) : null;
}

/** خطأ تكرار مفتاح لنفس المزود (مواصفة 4.4) */
export class DuplicateKeyError extends Error {
  constructor() {
    super("هذا المفتاح مضاف مسبقًا لنفس المزود");
    this.name = "DuplicateKeyError";
  }
}

export async function addKey(input: { provider: ProviderId; apiKey: string; label?: string }): Promise<ApiKeyRecord> {
  await ensureSchema();
  // رفض التكرار لنفس المزود
  const dup = await db().execute({
    sql: `SELECT id FROM api_keys WHERE provider = ? AND api_key = ?`,
    args: [input.provider, input.apiKey],
  });
  if (dup.rows.length > 0) throw new DuplicateKeyError();
  const id = randomUUID();
  const now = nowIso();
  await db().execute({
    sql: `INSERT INTO api_keys (id, provider, label, api_key, status, created_at) VALUES (?, ?, ?, ?, 'active', ?)`,
    args: [id, input.provider, input.label ?? "", input.apiKey, now],
  });
  return { id, provider: input.provider, label: input.label ?? "", apiKey: input.apiKey, status: "active", usageCount: 0, successCount: 0, failCount: 0, lastUsedAt: null, lastCheckedAt: null, lastError: null, createdAt: now };
}

/** تعطيل/تنشيط يدوي من الواجهة (مواصفة 4.4) */
export async function setKeyStatus(id: string, status: "active" | "disabled"): Promise<boolean> {
  await ensureSchema();
  const rs = await db().execute({ sql: `UPDATE api_keys SET status = ?, last_checked_at = ? WHERE id = ?`, args: [status, nowIso(), id] });
  return rs.rowsAffected > 0;
}

export async function deleteKey(id: string): Promise<boolean> {
  await ensureSchema();
  const rs = await db().execute({ sql: `DELETE FROM api_keys WHERE id = ?`, args: [id] });
  return rs.rowsAffected > 0;
}

/**
 * تحديث عدادات المفتاح بعد كل محاولة (مواصفة 4.3.1) — تُحدَّث دائمًا:
 * - disabled تلقائي عند رفض المفتاح (401/403)
 * - exhausted عند 402/نفاد الرصيد (يبقى في القاعدة والقائمة)
 * - مفتاح exhausted نجح مجددًا (شُحن رصيده) → يعود active
 */
export async function recordKeyUsage(
  key: ApiKeyRecord,
  result: { ok: boolean; errorClass?: string; error?: string }
): Promise<void> {
  await ensureSchema();
  let status: string = key.status;
  if (!result.ok) {
    if (result.errorClass === "disabled") status = "disabled";
    else if (result.errorClass === "exhausted" && key.status !== "disabled") status = "exhausted";
  } else if (key.status === "exhausted") {
    status = "active"; // رصيد المفتاح عاد فنجح — نعيد تنشيطه
  }
  await db().execute({
    sql: `UPDATE api_keys SET
            status = ?,
            usage_count = usage_count + 1,
            success_count = success_count + ?,
            fail_count = fail_count + ?,
            last_used_at = ?,
            last_error = ?
          WHERE id = ?`,
    args: [
      status,
      result.ok ? 1 : 0,
      result.ok ? 0 : 1,
      nowIso(),
      result.ok ? null : (result.error ?? "").slice(0, 300),
      key.id,
    ],
  });
}
