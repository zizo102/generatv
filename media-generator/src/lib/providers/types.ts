import type { ApiKeyRecord } from "../keys";
import type { ModelDef } from "../models";

/* ============================================================================
 * واجهة المزودات (مواصفة 5.2)
 * أي خطأ يُرمى كـ ProviderError { status, message } ليُصنَّف في جدول 4.2
 * ========================================================================== */

export interface ImageGenerationInput {
  prompt: string;
  aspect_ratio?: string;
  resolution?: string;
  background?: string;
  output_format?: string;
}

export interface VideoGenerationInput {
  prompt: string;
  image_url?: string;
  aspect_ratio?: string;
  resolution?: string;
  enable_audio?: boolean;
  duration?: number;
}

export type GenerationInput = ImageGenerationInput | VideoGenerationInput;

export interface ProviderCheckResult {
  status: "processing" | "completed" | "failed";
  urls?: string[];
  error?: string;
  progress?: number;
}

export interface ProviderAdapter {
  /** مهمة غير متزامنة (فيديو، وبعض الصور): تعيد providerTaskId */
  createTask(key: ApiKeyRecord, def: ModelDef, input: GenerationInput): Promise<{ providerTaskId: string }>;
  /** صور متزامنة إن كان المزود يدعمها (CometAPI تعيد النتيجة فورًا) */
  createImageSync?(key: ApiKeyRecord, def: ModelDef, input: ImageGenerationInput): Promise<{ urls: string[] }>;
  /** استعلام حالة مهمة جارية */
  checkTask(key: ApiKeyRecord, providerTaskId: string): Promise<ProviderCheckResult>;
}

/** حذف الحقول غير المعرفة قبل الإرسال للمزود */
export function stripUndefined<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out;
}
