import { NextResponse } from "next/server";
import { dbHealthy } from "@/lib/turso";
import { modelSummaries } from "@/lib/models";
import { mergerHealth } from "@/lib/merger";

/* GET /api/health — حالة الخادم (مواصفة 9) */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  let dbOk = false;
  let database: string;
  if (process.env.TURSO_DATABASE_URL) {
    dbOk = await dbHealthy();
    database = dbOk ? "turso-connected" : "turso-error";
  } else if (process.env.NODE_ENV === "production") {
    database = "not-configured"; // الإنتاج يفرض Turso عبر HTTP (توافق Vercel)
  } else {
    // وضع التطوير: قاعدة SQLite محلية تلقائية (file:./local-dev.db) — نفحص اتصالها الفعلي
    dbOk = await dbHealthy();
    database = dbOk ? "local-dev" : "local-dev-error";
  }

  const mergerBase = process.env.MERGER_API_BASE || "";
  let mergerHealthy = false;
  if (mergerBase) {
    mergerHealthy = await mergerHealth(); // GET {base}/api/config بمهلة 4 ثوانٍ
  }

  // الخادم سليم إذا كانت القاعدة متصلة، وخدمة الدمج سليمة إن كانت مطلوبة (مضبوطة)
  const ok = dbOk && (!mergerBase || mergerHealthy);

  return NextResponse.json(
    {
      ok,
      database,
      mcpEndpoint: "/mcp",
      models: modelSummaries(),
      merger: { base: mergerBase, healthy: mergerHealthy },
      authRequired: Boolean(process.env.MCP_ACCESS_TOKEN),
    },
    { status: ok || !mergerBase ? 200 : 503 }
  );
}
