import { ProviderError } from "../errors";
import type { ApiKeyRecord } from "../keys";
import type { ModelDef } from "../models";
import type { ImageGenerationInput, ProviderAdapter } from "./types";
import { stripUndefined } from "./types";

/* ============================================================================
 * مزود CometAPI — المزود الثاني (مواصفة 5.2)
 * - الصور: نقطة images المتوافقة مع OpenAI تعيد الرابط/b64_json فورًا (متزامنة)
 * - الفيديو: نقطة مهام غير متزامنة بنفس نمط create/check
 * ملاحظة: بدون مفتاح CometAPI صالح لم نتمكن من قياس نقطة الفيديو الحالية —
 * المسارات قابلة للتجاوز بمتغيرات البيئة (COMETAPI_VIDEO_CREATE_PATH/…CHECK_PATH)
 * عند إضافة مفتاح صالح لاحقًا. اتبع توثيق api.cometapi.com عند التعديل (القاعدة الذهبية 10).
 * ========================================================================== */

const COMETAPI_BASE = (process.env.COMETAPI_API_BASE || "https://api.cometapi.com").replace(/\/+$/, "");
const VIDEO_CREATE_PATH = process.env.COMETAPI_VIDEO_CREATE_PATH || "/v1/videos";
const VIDEO_CHECK_PATH = process.env.COMETAPI_VIDEO_CHECK_PATH || "/v1/videos";

async function cometFetch(key: ApiKeyRecord, path: string, init?: RequestInit): Promise<any> {
  let res: Response;
  try {
    res = await fetch(`${COMETAPI_BASE}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${key.apiKey}`,
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
      signal: AbortSignal.timeout(60_000),
    });
  } catch (e) {
    throw new ProviderError(undefined, `تعذر الوصول إلى CometAPI: ${(e as Error).message}`);
  }
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    const msg = body?.error?.message || body?.message || `HTTP ${res.status} من CometAPI`;
    throw new ProviderError(res.status, String(msg));
  }
  return body;
}

export const cometapiAdapter: ProviderAdapter = {
  /** صور متزامنة — تعيد النتيجة فورًا (مواصفة 5.2) */
  async createImageSync(key, def: ModelDef, input: ImageGenerationInput) {
    const body = await cometFetch(key, "/v1/images/generations", {
      method: "POST",
      body: JSON.stringify(
        stripUndefined({
          model: def.providerModel.cometapi,
          prompt: input.prompt,
          aspect_ratio: input.aspect_ratio,
          background: input.background,
          output_format: input.output_format,
        })
      ),
    });
    const urls: string[] = [];
    for (const item of body?.data ?? []) {
      if (typeof item?.url === "string" && item.url) {
        urls.push(item.url);
      } else if (typeof item?.b64_json === "string" && item.b64_json) {
        // قاعدة «روابط فقط»: لا ننزّل الملف — نكوّن رابط بيانات جاهز للعرض
        urls.push(`data:image/${input.output_format || "png"};base64,${item.b64_json}`);
      }
    }
    if (!urls.length) throw new ProviderError(500, "CometAPI لم تُعد أي نتائج للصورة");
    return { urls };
  },

  /** الفيديو عبر نقطة المهام غير المتزامنة بنفس نمط create/check (مواصفة 5.2) */
  async createTask(key, def, input) {
    const body = await cometFetch(key, VIDEO_CREATE_PATH, {
      method: "POST",
      body: JSON.stringify(stripUndefined({ model: def.providerModel.cometapi, ...input })),
    });
    const taskId = body?.taskId || body?.id || body?.data?.taskId || body?.data?.id;
    if (!taskId) throw new ProviderError(500, "استجابة غير متوقعة من CometAPI: لا يوجد معرّف مهمة");
    return { providerTaskId: String(taskId) };
  },

  async checkTask(key, providerTaskId) {
    const body = await cometFetch(key, `${VIDEO_CHECK_PATH}/${encodeURIComponent(providerTaskId)}`);
    const status = String(body?.status ?? body?.state ?? "").toLowerCase();
    if (["succeeded", "success", "completed", "done"].includes(status)) {
      const urls: string[] = Array.isArray(body?.resultUrls)
        ? body.resultUrls.filter((u: unknown) => typeof u === "string")
        : Array.isArray(body?.url)
          ? [String(body.url)]
          : [];
      if (!urls.length) throw new ProviderError(500, "نجحت المهمة لدى CometAPI دون روابط");
      return { status: "completed", urls };
    }
    if (["failed", "error", "cancelled"].includes(status)) {
      return { status: "failed", error: String(body?.error?.message || body?.failMsg || "فشل التوليد لدى CometAPI") };
    }
    return { status: "processing", progress: typeof body?.progress === "number" ? (body.progress <= 1 ? Math.round(body.progress * 100) : Math.round(body.progress)) : undefined };
  },
};
