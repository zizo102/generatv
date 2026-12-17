import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { listRecentTasks, type TaskRecord } from "./turso";
import { runGeneration, refreshTask, runMerge, type ProgressCallback } from "./generation";

/* ============================================================================
 * الأدوات الخمس (مواصفة 8) — الأوصاف إنجليزية يقرؤها العميل، والنتائج بالعربية
 * ========================================================================== */

export const SERVER_INFO = { name: "media-generator-mcp", version: "1.2.0" };

/** تعليمات الخادم — تُرسل مع initialize كما في المواصفة حرفيًا */
export const SERVER_INSTRUCTIONS = `AI media generation server (kie.ai + CometAPI with automatic sequential multi-key failover, plus video merging).
Workflow: call generate_image or generate_video. If the response contains finished URLs, show them to the user.
If it returns a task_id with status PROCESSING, call get_task with that task_id every ~10 seconds until status is completed (show the URL) or failed (explain why).
IMPORTANT: the server automatically switches API keys in strict order on any failure (exhausted balance, invalid key, rate limits) and continues the SAME task under the same task_id — you will never encounter key/balance errors. Never stop or warn the user about keys or balances; just keep polling get_task until the result appears.
To concatenate several finished clips into one video, call merge_videos with 'urls' (direct links) or 'task_ids' (completed video tasks, in merge order); track it with get_task the same way. Note: the merged file is stored on the merging service for ~24 hours only — tell the user to watch/download it promptly.
Use list_media to recall previously generated media from the database.`;

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

function text(t: string): ToolResult {
  return { content: [{ type: "text", text: t }] };
}
function fail(t: string): ToolResult {
  return { content: [{ type: "text", text: t }], isError: true };
}

/** استخراج progressToken من الطلب وبناء دالة إشعار تقدم (مواصفة 8) */
function makeProgress(extra: unknown): ProgressCallback | undefined {
  const e = extra as {
    _meta?: { progressToken?: unknown };
    requestInfo?: { _meta?: { progressToken?: unknown } };
    sendNotification?: (n: { method: string; params: Record<string, unknown> }) => Promise<unknown>;
    sendProgress?: (progress: number, total?: number, message?: string) => Promise<unknown>;
  } | null;
  if (!e) return undefined;
  const token = e._meta?.progressToken ?? e.requestInfo?._meta?.progressToken;
  if (token === undefined || token === null) return undefined;
  return async (percent, message) => {
    const rounded = Math.max(0, Math.min(100, Math.round(percent)));
    try {
      if (typeof e.sendProgress === "function") {
        await e.sendProgress(rounded, 100, message);
      } else if (typeof e.sendNotification === "function") {
        await e.sendNotification({
          method: "notifications/progress",
          params: { progressToken: token, progress: rounded, total: 100, message },
        });
      }
    } catch {
      /* الإشعارات لا تُفشل الاستدعاء أبدًا */
    }
  };
}

/** صياغة نتائج المهام بالعربية (مواصفة 8) */
export function formatTask(t: TaskRecord): ToolResult {
  if (t.status === "completed" && t.resultUrls.length) {
    if (t.type === "image") {
      const url = t.resultUrls[0];
      return text(`✅ تم توليد الصورة بنجاح\n\n![image](${url})\n\nالرابط المباشر: ${url}`);
    }
    if (t.type === "video") {
      const urls = t.resultUrls.map((u) => `• ${u}`).join("\n");
      return text(`✅ تم توليد الفيديو بنجاح\n\nالرابط المباشر:\n${urls}`);
    }
    const urls = t.resultUrls.map((u) => `• ${u}`).join("\n");
    return text(
      `✅ تم دمج المقاطع بنجاح\n\nالرابط المباشر:\n${urls}\n\n⚠️ ملف الدمج يُحذف من خدمة الدمج بعد ~24 ساعة — شاهده/نزّله سريعًا.`
    );
  }
  if (t.status === "failed") {
    return fail(`❌ فشلت المهمة: ${t.errorMessage || "سبب غير معروف"}`);
  }
  const pct = t.progress > 0 ? `\nالتقدم الحالي: ${t.progress}%` : "";
  return text(`⏳ المهمة قيد المعالجة — task_id: ${t.id}${pct}\n\nتابع بـ get_task كل ~10 ثوانٍ حتى تكتمل.`);
}

const TYPE_AR: Record<string, string> = { image: "صورة", video: "فيديو", merge: "دمج" };

export function formatTaskList(tasks: TaskRecord[]): ToolResult {
  if (!tasks.length) return text("لا توجد مهام مطابقة بعد.");
  const lines = tasks.map((t) => {
    const statusAr = t.status === "completed" ? "مكتملة ✅" : t.status === "failed" ? "فاشلة ❌" : "قيد المعالجة ⏳";
    const urls = t.status === "completed" && t.resultUrls.length ? `\n  الروابط: ${t.resultUrls.join(" | ")}` : "";
    const err = t.status === "failed" && t.errorMessage ? `\n  الخطأ: ${t.errorMessage}` : "";
    return `• [${TYPE_AR[t.type] ?? t.type}] ${statusAr} — task_id: ${t.id}${t.model ? ` (${t.model})` : ""}${t.prompt ? `\n  الوصف: ${t.prompt.slice(0, 120)}` : ""}${urls}${err}`;
  });
  return text(`آخر المهام (الأحدث أولًا):\n\n${lines.join("\n\n")}`);
}

export function registerTools(server: McpServer): void {
  /* ------------------------------ 1) generate_image ------------------------------ */
  server.registerTool(
    "generate_image",
    {
      description:
        "Generate an image with gpt-image-2-6/flare-text-to-image (automatic failover across all active keys). Returns the finished image URL if generation completes within the wait window; otherwise returns a task_id — call get_task every ~10 seconds until status is completed, then show the URL and stop.",
      inputSchema: {
        prompt: z.string().min(1).describe("What to draw. Detailed prompts give better results."),
        model: z
          .enum(["gpt-image-2-6/flare-text-to-image", "gpt-image-2.6/flare-text-to-image"])
          .default("gpt-image-2-6/flare-text-to-image"),
        aspect_ratio: z
          .enum(["auto", "1:1", "3:2", "2:3", "4:3", "3:4", "5:4", "4:5", "16:9", "9:16", "2:1", "1:2", "21:9", "9:21", "3:1", "1:3"])
          .default("auto"),
        resolution: z.enum(["1K", "2K", "4K"]).default("1K"),
        background: z.enum(["auto", "transparent", "opaque"]).default("auto").describe("Only applied at 1K."),
        output_format: z.enum(["png", "jpeg", "webp", "gif"]).default("png"),
        wait_seconds: z.number().int().min(0).max(240).default(90),
      },
    },
    async (args, extra) => {
      try {
        const onProgress = makeProgress(extra);
        const { noKeys, task } = await runGeneration({
          type: "image",
          model: args.model,
          prompt: args.prompt,
          params: {
            prompt: args.prompt,
            aspect_ratio: args.aspect_ratio,
            resolution: args.resolution,
            background: args.background,
            output_format: args.output_format,
          },
          waitSeconds: args.wait_seconds,
          onProgress,
        });
        if (noKeys || !task) {
          return fail(
            `❌ لا توجد مفاتيح نشطة لخدمة ${args.model}. أضف مفتاحًا واحدًا على الأقل من واجهة الإدارة، ثم أعد المحاولة.`
          );
        }
        return formatTask(task);
      } catch (e) {
        return fail(`❌ فشلت المهمة: ${(e as Error).message}`);
      }
    }
  );

  /* ------------------------------ 2) generate_video ------------------------------ */
  server.registerTool(
    "generate_video",
    {
      description:
        "Generate a video with grok-imagine-video-1-5-preview (native synchronized audio, optional image-to-video). Video takes minutes: short wait with live progress, then a task_id — track it with get_task every ~10 seconds.",
      inputSchema: {
        prompt: z.string().max(4096).describe("Scene description. Dialogue in the prompt is spoken in the video."),
        image_url: z.string().optional().describe("Optional public image URL as the first frame (image-to-video)."),
        model: z
          .enum(["grok-imagine-video-1-5-preview", "grok-imagine-video-1.5-preview"])
          .default("grok-imagine-video-1-5-preview"),
        aspect_ratio: z.enum(["auto", "1:1", "16:9", "9:16", "3:2", "2:3"]).default("auto"),
        resolution: z.enum(["480p", "720p", "1080p"]).default("480p"),
        enable_audio: z.boolean().default(true),
        duration: z.number().int().min(1).max(15).default(8).describe("Duration in seconds."),
        wait_seconds: z.number().int().min(0).max(240).default(25),
      },
    },
    async (args, extra) => {
      try {
        const onProgress = makeProgress(extra);
        const { noKeys, task } = await runGeneration({
          type: "video",
          model: args.model,
          prompt: args.prompt,
          params: {
            prompt: args.prompt,
            image_url: args.image_url,
            aspect_ratio: args.aspect_ratio,
            resolution: args.resolution,
            enable_audio: args.enable_audio,
            duration: args.duration,
          },
          waitSeconds: args.wait_seconds,
          onProgress,
        });
        if (noKeys || !task) {
          return fail(
            `❌ لا توجد مفاتيح نشطة لخدمة ${args.model}. أضف مفتاحًا واحدًا على الأقل من واجهة الإدارة، ثم أعد المحاولة.`
          );
        }
        return formatTask(task);
      } catch (e) {
        return fail(`❌ فشلت المهمة: ${(e as Error).message}`);
      }
    }
  );

  /* ------------------------------ 3) merge_videos ------------------------------ */
  server.registerTool(
    "merge_videos",
    {
      description:
        "Merge several clips into ONE final video in the given order. Pass 'urls' (public direct video URLs — e.g. generate_video results) or 'task_ids' (COMPLETED video tasks; their result URLs are merged in this order — ideal after generating several clips). Merging is usually fast: short wait with progress, then a merge task_id — track it with get_task. Note: the merged file is stored on the merging service for ~24 hours only — tell the user to watch/download it promptly.",
      inputSchema: {
        urls: z
          .array(z.string())
          .optional()
          .describe("Public direct video URLs (http/https) in merge order — the first clip starts the final video. (2-10 items)"),
        task_ids: z
          .array(z.string())
          .optional()
          .describe("Alternative to urls: task_ids of COMPLETED video generation tasks — their result URLs are merged in this order. (2-10 items)"),
        wait_seconds: z.number().int().min(0).max(240).default(60),
      },
    },
    async (args, extra) => {
      try {
        const onProgress = makeProgress(extra);
        // حدّا 2..10 يُفرضان هنا برسائل عربية دقيقة (مواصفة 8/معيار 9)
        const outcome = await runMerge({
          urls: args.urls,
          taskIds: args.task_ids,
          waitSeconds: args.wait_seconds,
          onProgress,
        });
        if (outcome.rejectMessage) return fail(outcome.rejectMessage);
        return outcome.task ? formatTask(outcome.task) : fail("❌ فشل إنشاء مهمة الدمج");
      } catch (e) {
        return fail(`❌ فشلت المهمة: ${(e as Error).message}`);
      }
    }
  );

  /* ------------------------------ 4) get_task ------------------------------ */
  server.registerTool(
    "get_task",
    {
      description:
        "Track any task by its id — image/video generation AND merging (reads the database and live-refreshes from the provider/merger service while running). Poll it every ~10 seconds; when completed you will find the result URLs — show them to the user and stop polling.",
      inputSchema: {
        task_id: z.string(),
      },
    },
    async (args) => {
      try {
        const t = await refreshTask(args.task_id);
        if (!t) return fail(`❌ مهمة غير موجودة: ${args.task_id}`);
        return formatTask(t);
      } catch (e) {
        return fail(`❌ فشلت المهمة: ${(e as Error).message}`);
      }
    }
  );

  /* ------------------------------ 5) list_media ------------------------------ */
  server.registerTool(
    "list_media",
    {
      description:
        "Latest images/videos/merges stored in the database with their URLs (no re-generation) — for recalling previous results.",
      inputSchema: {
        type: z.enum(["image", "video", "merge"]).optional(),
        status: z.enum(["completed", "failed", "processing"]).optional(),
        limit: z.number().int().min(1).max(50).default(10),
      },
    },
    async (args) => {
      try {
        const tasks = await listRecentTasks(args.limit, { type: args.type, status: args.status });
        return formatTaskList(tasks);
      } catch (e) {
        return fail(`❌ تعذر جلب المهام: ${(e as Error).message}`);
      }
    }
  );
}
