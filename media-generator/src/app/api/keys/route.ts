import { NextResponse } from "next/server";
import { addKey, DuplicateKeyError, listKeys, maskKey, type ApiKeyRecord } from "@/lib/keys";

/* إدارة المفاتيح من الواجهة (مواصفة 4.4) — المفتاح مُقنَّع دائمًا في كل استجابة */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** لا يُعاد المفتاح الكامل في أي استجابة أبدًا (القاعدة الذهبية 9) */
function toRow(k: ApiKeyRecord) {
  return {
    id: k.id,
    provider: k.provider,
    label: k.label,
    maskedKey: maskKey(k.apiKey),
    status: k.status,
    usage_count: k.usageCount,
    success_count: k.successCount,
    fail_count: k.failCount,
    last_used_at: k.lastUsedAt,
    last_checked_at: k.lastCheckedAt,
    last_error: k.lastError,
    created_at: k.createdAt,
  };
}

export async function GET() {
  const keys = await listKeys();
  return NextResponse.json({ keys: keys.map(toRow) });
}

export async function POST(req: Request) {
  let body: { provider?: string; api_key?: string; label?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "جسم JSON غير صالح" }, { status: 400 });
  }
  const provider = body.provider;
  const apiKey = (body.api_key ?? "").trim();
  const label = (body.label ?? "").trim();
  if (provider !== "kie" && provider !== "cometapi") {
    return NextResponse.json({ error: "المزود يجب أن يكون kie أو cometapi" }, { status: 400 });
  }
  if (!apiKey || apiKey.length < 8) {
    return NextResponse.json({ error: "المفتاح غير صالح" }, { status: 400 });
  }
  try {
    const key = await addKey({ provider, apiKey, label });
    return NextResponse.json({ key: toRow(key) }, { status: 201 });
  } catch (e) {
    if (e instanceof DuplicateKeyError) {
      return NextResponse.json({ error: e.message }, { status: 409 });
    }
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}
