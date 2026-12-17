import { NextResponse } from "next/server";
import { deleteKey, getKeyById, maskKey, setKeyStatus } from "@/lib/keys";

/* PATCH/DELETE /api/keys/{id} — تعطيل/تنشيط وحذف (مواصفة 4.4) */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  let body: { status?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "جسم JSON غير صالح" }, { status: 400 });
  }
  if (body.status !== "active" && body.status !== "disabled") {
    return NextResponse.json({ error: "الحالة يجب أن تكون active أو disabled" }, { status: 400 });
  }
  const ok = await setKeyStatus(id, body.status);
  if (!ok) return NextResponse.json({ error: "المفتاح غير موجود" }, { status: 404 });
  const key = await getKeyById(id);
  return NextResponse.json({ key: key ? { ...key, maskedKey: maskKey(key.apiKey), apiKey: undefined } : null });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const ok = await deleteKey(id);
  if (!ok) return NextResponse.json({ error: "المفتاح غير موجود" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
