import { ProviderError } from "../errors";
import type { ApiKeyRecord } from "../keys";
import type { ModelDef } from "../models";
import type { GenerationInput, ImageGenerationInput, ProviderAdapter, VideoGenerationInput } from "./types";
import { stripUndefined } from "./types";

/* ============================================================================
 * مزود kie.ai — المزود الأساسي عبر Jobs API الموحد (مواصفة 5.2)
 * الأشكال أدناه موثقة من docs.kie.ai (تم التحقق منها بنداءات حقيقية):
 *   POST https://api.kie.ai/api/v1/jobs/createTask  {model, input} → {code, msg, data:{taskId}}
 *   GET  https://api.kie.ai/api/v1/jobs/recordInfo?taskId= → {code, msg, data:{state, resultJson, failMsg}}
 * ⚠ انتبه: kie يعيد HTTP 200 حتى مع الأخطاء — نفحص حقل code في الجسم دائمًا
 *   و resultJson نص يحتاج JSON.parse ثانيًا
 * ========================================================================== */

const KIE_BASE = (process.env.KIE_API_BASE || "https://api.kie.ai").replace(/\/+$/, "");

async function kieRequest(key: ApiKeyRecord, path: string, init?: RequestInit): Promise<any> {
  let res: Response;
  try {
    res = await fetch(`${KIE_BASE}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${key.apiKey}`,
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    // خطأ شبكة/timeout → بلا status → فئة temporary (مواصفة 4.2)
    throw new ProviderError(undefined, `تعذر الوصول إلى kie.ai: ${(e as Error).message}`);
  }
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  // الخطأ الحقيقي عند kie يظهر في code داخل الجسم وليس حالة HTTP
  if (body && typeof body.code === "number" && body.code !== 200) {
    throw new ProviderError(body.code, String(body.msg || body.message || "خطأ من kie.ai"));
  }
  if (!res.ok) {
    throw new ProviderError(res.status, String(body?.msg || `HTTP ${res.status} من kie.ai`));
  }
  return body;
}

function buildKieInput(def: ModelDef, input: GenerationInput): Record<string, unknown> {
  if (def.type === "image") {
    const i = input as ImageGenerationInput;
    return stripUndefined({
      prompt: i.prompt,
      aspect_ratio: i.aspect_ratio,
      resolution: i.resolution,
      background: i.background,
      output_format: i.output_format,
    });
  }
  const i = input as VideoGenerationInput;
  // image_url الواحدة تُحوَّل إلى image_urls (نموذج grok-imagine يعتمد مصفوفة بحد أقصى عنصر واحد)
  return stripUndefined({
    prompt: i.prompt,
    image_urls: i.image_url ? [i.image_url] : undefined,
    aspect_ratio: i.aspect_ratio,
    resolution: i.resolution,
    enable_audio: i.enable_audio,
    duration: i.duration,
  });
}

function tryParse(text: unknown): any {
  try {
    return JSON.parse(String(text));
  } catch {
    return null;
  }
}

export const kieAdapter: ProviderAdapter = {
  async createTask(key, def, input) {
    const body = await kieRequest(key, "/api/v1/jobs/createTask", {
      method: "POST",
      body: JSON.stringify({ model: def.providerModel.kie, input: buildKieInput(def, input) }),
    });
    const taskId = body?.data?.taskId;
    if (!taskId) throw new ProviderError(500, "استجابة غير متوقعة من kie.ai: لا يوجد taskId");
    return { providerTaskId: String(taskId) };
  },

  async checkTask(key, providerTaskId) {
    const body = await kieRequest(
      key,
      `/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(providerTaskId)}`
    );
    const d = body?.data ?? {};
    if (d.state === "success") {
      // resultJson نص يحتاج JSON.parse — نفضّل الحقل المفروغ response عند وجوده ثم نحلل النص (مواصفة 5.2)
      const parsed = d.response ?? tryParse(d.resultJson);
      const urls: string[] = Array.isArray(parsed?.resultUrls) ? parsed.resultUrls.filter((u: unknown) => typeof u === "string") : [];
      if (!urls.length) throw new ProviderError(500, "نجحت المهمة لدى kie.ai دون روابط نتائج");
      return { status: "completed", urls };
    }
    if (d.state === "fail") {
      return { status: "failed", error: String(d.failMsg || "فشل التوليد لدى المزود") };
    }
    // waiting | queuing | generating — قد يأتي progress كنسبة 0..100 أو كسر 0..1
    let progress: number | undefined;
    if (typeof d.progress === "number") {
      progress = d.progress <= 1 ? Math.round(d.progress * 100) : Math.round(d.progress);
    }
    return { status: "processing", progress };
  },
};
