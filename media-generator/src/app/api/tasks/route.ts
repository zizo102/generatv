import { NextResponse } from "next/server";
import { listRecentTasks, taskStats } from "@/lib/turso";

/* GET /api/tasks — قائمة أحدث المهام + الإحصائيات للوحة التحكم (مواصفة 9ب) */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  if (url.searchParams.get("stats") === "1") {
    const stats = await taskStats();
    return NextResponse.json({ stats });
  }
  const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") ?? 15)));
  const type = url.searchParams.get("type") ?? undefined;
  const status = url.searchParams.get("status") ?? undefined;
  const tasks = await listRecentTasks(limit, { type, status });
  return NextResponse.json({
    tasks: tasks.map((t) => ({
      id: t.id,
      type: t.type,
      status: t.status,
      progress: t.progress,
      model: t.model,
      prompt: t.prompt,
      resultUrls: t.resultUrls,
      error_message: t.errorMessage,
      attempts: t.attempts,
      created_at: t.createdAt,
    })),
  });
}
