/* ============================================================================
 * عميل خدمة دمج الفيديو — Video Merger API v2 (مواصفة 7)
 * العنوان من MERGER_API_BASE — بلا مفاتيح أو توثيق
 * المخرجات MP4 (H.264+AAC) حتى 1080p بجودة CRF 18 — لا توجد معاملات resolution/fps
 * القيود: 10 مقاطع كحد أقصى، 200MB للمصدر، 150MB للناتج، 600 ثانية إجمالًا، حذف تلقائي بعد 24 ساعة
 * ========================================================================== */

export function mergerBase(): string {
  return (process.env.MERGER_API_BASE || "").replace(/\/+$/, "");
}

/** خطأ HTTP معلن من الخدمة = فشل حتمي فوري — لا إعادة محاولة (مواصفة 7.3.5) */
export class MergerHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "MergerHttpError";
  }
}

async function mergerFetch(path: string, timeoutMs: number, init?: RequestInit): Promise<any> {
  const base = mergerBase();
  if (!base) throw new MergerHttpError(0, "MERGER_API_BASE غير مضبوط — لا يمكن استخدام خدمة الدمج");
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    // أخطاء شبكتنا نحن (timeout/fetch) = مؤقتة → يدعها المستدعي تستمر بالاستعلام (مواصفة 7.3.5)
    throw new Error(`تعذر الوصول إلى خدمة الدمج: ${(e as Error).message}`);
  }
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    const msg = body?.error || `HTTP ${res.status} من خدمة الدمج`;
    throw new MergerHttpError(res.status, String(msg));
  }
  return body;
}

/** إنشاء مهمة دمج: POST /api/jobs مع {"videos": [...]} بالترتيب */
export async function mergerCreateJob(videos: string[]): Promise<{ jobId: string; status: string; expiresAt?: string }> {
  const body = await mergerFetch("/api/jobs", 20_000, {
    method: "POST",
    body: JSON.stringify({ videos }),
  });
  const jobId = body?.jobId ?? body?.id;
  if (!jobId) throw new MergerHttpError(500, "استجابة غير متوقعة من خدمة الدمج: لا يوجد jobId");
  return { jobId: String(jobId), status: String(body?.status ?? "queued"), expiresAt: body?.expiresAt };
}

export interface MergerJobState {
  status: "queued" | "processing" | "done" | "failed";
  progress: number;
  videoUrl?: string;
  downloadUrl?: string;
  size?: number;
  duration?: number;
  resolution?: string;
  error?: string;
  expiresAt?: string;
}

const DONE_SET = ["done", "completed", "complete", "success", "succeeded", "finished"];
const FAIL_SET = ["error", "failed", "failure", "cancelled"];

/** توحيد رابط النتيجة — بعض النسخ تعيد روابط نسبية فنسبقها بعنوان الخدمة */
function absoluteUrl(url: string | undefined): string | undefined {
  if (!url) return url;
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith("/")) return `${mergerBase()}${url}`;
  return url;
}

/** استعلام حالة مهمة الدمج — تحليل دفاعي (مواصفة 7.2) */
export async function mergerGetJob(jobId: string): Promise<MergerJobState> {
  let body: any;
  try {
    body = await mergerFetch(`/api/jobs/${encodeURIComponent(jobId)}`, 15_000);
  } catch (e) {
    if (e instanceof MergerHttpError && e.status === 404) {
      // الخدمة أعلنت 404 → فشل نهائي
      throw new MergerHttpError(404, "مهمة الدمج غير موجودة في الخدمة (حُذفت أو انتهت صلاحيتها بعد 24 ساعة)");
    }
    throw e; // خطأ شبكة مؤقت
  }
  // جسم فيه error بدون حقل status → فشل فورًا (مواصفة 7.2)
  const rawStatus = body?.status === undefined || body?.status === null ? "" : String(body.status).toLowerCase();
  if (body?.error && !rawStatus) {
    throw new MergerHttpError(500, String(body.error));
  }
  if (DONE_SET.includes(rawStatus)) {
    // progress قد يأتي كسرًا 0..1 → نضربه في 100 (مواصفة 7.2)
    let progress = typeof body?.progress === "number" ? body.progress : 100;
    if (progress <= 1) progress = progress * 100;
    return {
      status: "done",
      progress: 100,
      videoUrl: absoluteUrl(body?.videoUrl),
      downloadUrl: absoluteUrl(body?.downloadUrl),
      size: body?.size,
      duration: body?.duration,
      resolution: body?.resolution,
      expiresAt: body?.expiresAt,
    };
  }
  if (FAIL_SET.includes(rawStatus)) {
    throw new MergerHttpError(500, String(body?.error || "فشل الدمج في الخدمة"));
  }
  let progress = typeof body?.progress === "number" ? body.progress : 0;
  if (progress > 0 && progress <= 1) progress = progress * 100;
  return { status: rawStatus === "processing" ? "processing" : "queued", progress: Math.round(progress) };
}

/** تنفيذ الدمج — يستغرق ~10-15 ثانية (blocking) ويُطلق خلفيًا مرة واحدة فقط (مواصفة 7.3.3) */
export async function mergerProcess(jobId: string): Promise<any> {
  return mergerFetch(`/api/jobs/${encodeURIComponent(jobId)}/process`, 280_000, { method: "POST" });
}

/** رابط النتيجة الاحتياطي عند غياب videoUrl/downloadUrl (مواصفة 7.2) */
export function mergerFallbackVideoUrl(jobId: string): string {
  return `${mergerBase()}/api/jobs/${jobId}/video`;
}

/** فحص جهوزية الخدمة عبر GET /api/config بمهلة 4 ثوانٍ (مواصفة 9) */
export async function mergerHealth(): Promise<boolean> {
  const base = mergerBase();
  if (!base) return false;
  try {
    const res = await fetch(`${base}/api/config`, { signal: AbortSignal.timeout(4_000) });
    return res.ok;
  } catch {
    return false;
  }
}
