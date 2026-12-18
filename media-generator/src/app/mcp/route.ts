import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { registerTools, SERVER_INFO, SERVER_INSTRUCTIONS } from "@/lib/mcp-tools";

/* ============================================================================
 * خادم MCP على المسار /mcp — نقل Streamable HTTP حسب مواصفة MCP (مواصفة 8)
 *
 * ملاحظة معمارية: داخل Next.js App Router لا توجد كائنات Node (IncomingMessage/
 * ServerResponse) بل Request/Response قياسية. توصي SDK الرسمية نفسها باستخدام
 * WebStandardStreamableHTTPServerTransport (وهو جوهر StreamableHTTPServerTransport
 * نفسه — الأخير مجرد غلاف Node حوله) لبيئات الويب القياسية، فنستخدمه مباشرة
 * دون أي محاكاة أو JSON-RPC يدوي.
 *
 * POST لرسائل JSON-RPC، DELETE لإنهاء الجلسة، GET يرفضه النقل (405).
 * إذا ضُبط MCP_ACCESS_TOKEN يُطلب Authorization: Bearer على المسار.
 * ========================================================================== */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// خريطة الجلسات على globalThis لتنجو من إعادة تحميل الوحدات في وضع التطوير
const g = globalThis as unknown as { __mcpTransports?: Map<string, WebStandardStreamableHTTPServerTransport> };
const transports: Map<string, WebStandardStreamableHTTPServerTransport> = (g.__mcpTransports ??= new Map());

function authorized(req: Request): boolean {
  const token = process.env.MCP_ACCESS_TOKEN;
  if (!token) return true;
  return req.headers.get("authorization") === `Bearer ${token}`;
}

async function handle(req: Request): Promise<Response> {
  if (!authorized(req)) {
    return new Response("Unauthorized", { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="mcp"' } });
  }

  const sessionId = req.headers.get("mcp-session-id") ?? undefined;
  let transport = sessionId ? transports.get(sessionId) : undefined;

  if (!transport) {
    if (sessionId) {
      // جلسة غير معروفة — انتهت أو لم تُنشأ على هذه النسخة
      return new Response("Bad Request: Session not found", { status: 404 });
    }
    // جلسة جديدة: خادم McpServer + transport بتوليد معرّف جلسة (stateful)
    const t = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        transports.set(id, t);
      },
      onsessionclosed: (id) => {
        transports.delete(id);
      },
    });
    const server = new McpServer(SERVER_INFO, { instructions: SERVER_INSTRUCTIONS });
    registerTools(server);
    await server.connect(t);
    transport = t;
  }

  // النقل يقرأ الجسم ويصنّع الاستجابة (SSE حي أو JSON) بنفسه
  return transport.handleRequest(req);
}

export async function POST(req: Request): Promise<Response> {
  return handle(req);
}

export async function DELETE(req: Request): Promise<Response> {
  return handle(req);
}

export async function GET(req: Request): Promise<Response> {
  return handle(req);
}
