/* ============================================================================
 * سجل الموديلات (مواصفة 5.1) — الموديلان المدمجان قابلتان للتجاوز بمتغيرات البيئة
 * ========================================================================== */

export type ProviderId = "kie" | "cometapi";
export type TaskProvider = ProviderId | "merger";
export type MediaType = "image" | "video" | "merge";

export interface ModelDef {
  /** الاسم كما يراه عميل MCP */
  canonical: string;
  /** صيغ بديلة نقبلها ونوحدّها (شرطات/نقاط) */
  aliases: string[];
  type: "image" | "video";
  /** من يستطيع خدمته — تُجرَّب مفاتيحهم كلها بالترتيب التسلسلي */
  providers: ProviderId[];
  /** اسم الموديل كما يُرسل لكل مزود */
  providerModel: Record<ProviderId, string>;
}

export const MODELS: ModelDef[] = [
  {
    canonical: "gpt-image-2-6/flare-text-to-image",
    aliases: ["gpt-image-2.6/flare-text-to-image"],
    type: "image",
    providers: ["kie", "cometapi"],
    providerModel: {
      kie: process.env.KIE_IMAGE_MODEL || "gpt-image-2-6/flare-text-to-image",
      cometapi: process.env.COMETAPI_IMAGE_MODEL || "gpt-image-2.6-flare-text-to-image",
    },
  },
  {
    canonical: "grok-imagine-video-1-5-preview",
    aliases: ["grok-imagine-video-1.5-preview"],
    type: "video",
    providers: ["kie", "cometapi"],
    providerModel: {
      kie: process.env.KIE_VIDEO_MODEL || "grok-imagine-video-1-5-preview",
      cometapi: process.env.COMETAPI_VIDEO_MODEL || "grok-imagine-video-1-5-preview",
    },
  },
];

/** توحيد اسم الموديل عبر الصيغ البديلة (النقاط ≈ الشرطات) */
export function resolveModel(name: string): ModelDef | null {
  const norm = (s: string) => s.trim().toLowerCase().replace(/\./g, "-");
  const target = norm(name);
  return (
    MODELS.find(
      (m) => norm(m.canonical) === target || m.aliases.some((a) => norm(a) === target)
    ) ?? null
  );
}

/** ملخص الموديلات لعرضها في /api/health */
export function modelSummaries(): { canonical: string; type: string; providers: string[] }[] {
  return MODELS.map((m) => ({ canonical: m.canonical, type: m.type, providers: m.providers }));
}
