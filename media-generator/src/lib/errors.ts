/* ============================================================================
 * تصنيف أخطاء المزودين — الدالة الموحدة classifyProviderError (مواصفة 4.2)
 * أي خطأ من مزود يُرمى كـ ProviderError { status, message } ليُصنَّف هنا
 * ========================================================================== */

export class ProviderError extends Error {
  /** حالة HTTP أو كود الخطأ من جسم المزود (kie يرسل HTTP 200 مع code خطأ بالجسم) */
  constructor(
    public readonly status: number | undefined,
    message: string
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export type ErrorClass = "disabled" | "exhausted" | "provider" | "params" | "temporary";

// أنماط نصية لكل فئة (غير حساسة لحالة الأحرف)
const EXHAUSTED_RE = /insufficient|quota|balance|credit|out of credits|exhausted|充值/i;
const DISABLED_RE = /invalid api key|unauthorized|forbidden|authentication/i;
const PROVIDER_MODEL_RE = /model not found|unsupported model/i;

/**
 * تصنيف الخطأ حسب الجدول:
 * - exhausted يُفحص قبل params لأن بعض المزودين يرسلون نفاد الرصيد بحالة 400 (مواصفة 4.2)
 * - 401/403 أو أنماط الرفض → المفتاح مرفوض (disabled تلقائي)
 * - موديل غير مدعوم مع 400/404/422 → provider (انتقل لمزود آخر)
 * - 400/422 → params (توقف فورًا — تبديل المفاتيح لن يحل خطأ معطيات)
 * - 429/5xx/شبكة/timeout → temporary (انتقل للتالي والمفتاح يبقى سليمًا)
 */
export function classifyProviderError(status: number | undefined, message: string): ErrorClass {
  const msg = message || "";
  // 1) نفاد الرصيد — أولًا وقبل كل شيء (بما فيه رسائل 400)
  if (status === 402 || EXHAUSTED_RE.test(msg)) return "exhausted";
  // 2) مفتاح مرفوض
  if (status === 401 || status === 403 || DISABLED_RE.test(msg)) return "disabled";
  // 3) موديل غير مدعوم لدى هذا المزود
  if (PROVIDER_MODEL_RE.test(msg) && (status === 400 || status === 404 || status === 422)) return "provider";
  // 4) خطأ معطيات الطلب — توقف فوري
  if (status === 400 || status === 422) return "params";
  // 5) مؤقت: 429، 5xx، انقطاع شبكة، timeout
  return "temporary";
}
