import { randomUUID } from "node:crypto";
import {
  getTask,
  insertTask,
  updateTask,
  type TaskRecord,
} from "./turso";
import { getKeyById, getKeyPool, recordKeyUsage, type ApiKeyRecord } from "./keys";
import { classifyProviderError, ProviderError, type ErrorClass } from "./errors";
import { resolveModel, type ModelDef, type ProviderId } from "./models";
import type { GenerationInput } from "./providers/types";
import { kieAdapter } from "./providers/kie";
import { cometapiAdapter } from "./providers/cometapi";
import {
  MergerHttpError,
  mergerCreateJob,
  mergerFallbackVideoUrl,
  mergerGetJob,
  mergerProcess,
} from "./merger";

/* ============================================================================
 * منسّق التوليد (مواصفة 6) + خدمة الدمج (مواصفة 7.3)
 * القواعد الجوهرية:
 * - المفاتيح تُجرَّب بترتيب تسلسلي صارم، وأول نجاح يربط المهمة
 * - فشل مفتاح/رصيد في المنتصف → إعادة إنشاء نفس المهمة بنفس task_id على المفتاح التالي
 * - فشل كل المفاتيح → المهمة تبقى processing «بانتظار توفر مفتاح صالح…» وتُعاد المحاولة
 *   تلقائيًا مع كل get_task بعد تهدئة ~45 ثانية
 * - نموذج الذكاء الاصطناعي لا يرى أخطاء مفاتيح/رصيد أبدًا
 * ========================================================================== */

export type ProgressCallback = (percent: number, message: string) => Promise<void> | void;

export interface AttemptRecord {
  provider: string;
  keyId: string;
  keyLabel: string;
  ok: boolean;
  errorClass?: ErrorClass;
  error?: string;
  at: string;
}

/** نمط رسائل مشكلات مفتاح/رصيد عند فشل مزود في المنتصف (مواصفة 4.3.2) */
const KEYISH_FAIL = /insufficient|balance|credit|quota|402|401|unauthorized/i;

/** تهدئة إعادة المحاولة للمهام المنتظرة مفتاحًا صالحًا (مواصفة 4.3.3) */
const RETRY_COOLDOWN_MS = 45_000;

const ADAPTERS = { kie: kieAdapter, cometapi: cometapiAdapter } as const;
type AnyAdapter = (typeof ADAPTERS)[ProviderId];

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** تسجيل محاولة (نجاح أو فشل) في سجل المهمة وعدّادات المفتاح — يُحدَّثان دائمًا (مواصفة 4.3.1) */
async function recordAttempt(
  taskId: string,
  attempts: AttemptRecord[],
  key: ApiKeyRecord,
  result: { ok: boolean; errorClass?: ErrorClass; error?: string }
): Promise<AttemptRecord[]> {
  const attempt: AttemptRecord = {
    provider: key.provider,
    keyId: key.id,
    keyLabel: key.label,
    ok: result.ok,
    errorClass: result.errorClass,
    error: result.error,
    at: new Date().toISOString(),
  };
  attempts.push(attempt);
  // العدادات والسجل يُحدَّثان دائمًا حتى لو فشلت المهمة كلها
  await recordKeyUsage(key, result).catch(() => {});
  await updateTask(taskId, { attempts });
  return attempts;
}

function isProviderError(e: unknown): e is ProviderError {
  return e instanceof ProviderError;
}

export interface BindResult {
  /** ارتبطت المهمة بمزود ومفتاح */
  bound?: { key: ApiKeyRecord; providerTaskId: string };
  /** صورة متزامنة اكتملت فورًا */
  completedUrls?: string[];
  /** خطأ معطيات — توقف فوري (لا يفيد تبديل المفاتيح) */
  paramsError?: string;
  attempts: AttemptRecord[];
}

/**
 * يجرّب المرشحين بالترتيب من startIndex — أول نجاح يربط المهمة (مواصفة 4.3.1)
 * المرشحون مرتّبون بترتيب الإضافة الصارم من getKeyPool
 */
async function bindTask(
  task: TaskRecord,
  candidates: ApiKeyRecord[],
  startIndex: number,
  attempts: AttemptRecord[]
): Promise<BindResult> {
  const def = resolveModel(task.model);
  if (!def) return { attempts, paramsError: `موديل غير معروف: ${task.model}` };
  const input = JSON.parse(task.paramsJson || "{}") as GenerationInput;
  for (let i = startIndex; i < candidates.length; i++) {
    const key = candidates[i];
    const adapter: AnyAdapter = ADAPTERS[key.provider];
    try {
      // مسار الصور المتزامنة أولًا إن كان المزود يدعمه (يعيد النتيجة فورًا)
      if (task.type === "image" && adapter.createImageSync) {
        const { urls } = await adapter.createImageSync(key, def, input as GenerationInput);
        attempts = await recordAttempt(task.id, attempts, key, { ok: true });
        await updateTask(task.id, {
          provider: key.provider,
          keyId: key.id,
          status: "completed",
          progress: 100,
          resultUrls: urls,
        });
        return { completedUrls: urls, attempts };
      }
      const { providerTaskId } = await adapter.createTask(key, def, input);
      attempts = await recordAttempt(task.id, attempts, key, { ok: true });
      await updateTask(task.id, {
        provider: key.provider,
        providerTaskId,
        keyId: key.id,
        status: "processing",
        progress: 3,
        errorMessage: null,
      });
      return { bound: { key, providerTaskId }, attempts };
    } catch (e) {
      const pe = isProviderError(e) ? e : new ProviderError(undefined, (e as Error).message);
      const cls = classifyProviderError(pe.status, pe.message);
      attempts = await recordAttempt(task.id, attempts, key, { ok: false, errorClass: cls, error: pe.message });
      if (cls === "params") {
        // خطأ معطيات الطلب — توقف فورًا، تبديل المفاتيح لن يحله (مواصفة 4.2)
        return { attempts, paramsError: pe.message };
      }
      // disabled / exhausted / provider / temporary → جرّب المفتاح التالي فورًا
    }
  }
  return { attempts }; // فشل الإنشاء على كل المفاتيح
}

/** إعادة ربط مهمة على المفتاح التالي بعد فشل مزود/مفتاح — بنفس task_id (مواصفة 4.3.2) */
async function rebindFromCurrent(
  task: TaskRecord,
  currentKeyId: string | null,
  attempts: AttemptRecord[]
): Promise<BindResult> {
  const def = resolveModel(task.model);
  if (!def) return { attempts, paramsError: `موديل غير معروف: ${task.model}` };
  const pool = await getKeyPool(def.providers);
  const idx = pool.findIndex((k) => k.id === currentKeyId);
  // نبدأ من المفتاح الذي بعد الحالي بالترتيب؛ وحُذف المفتاح الحالي أو عُطّل → من البداية
  return bindTask(task, pool, idx >= 0 ? idx + 1 : 0, attempts);
}

function estimateProgress(elapsedMs: number, windowMs: number, providerProgress?: number): number {
  if (typeof providerProgress === "number" && providerProgress > 0) return Math.min(99, Math.round(providerProgress));
  // تقدير زمني عند غياب نسبة من المزود
  const frac = windowMs > 0 ? Math.min(1, elapsedMs / windowMs) : 0.5;
  return Math.min(90, Math.round(5 + frac * 85));
}

/** بث إشعار تقدم عربي كل ~3 ثوانٍ (مواصفة 6.5) */
async function notifyProgress(onProgress: ProgressCallback | undefined, percent: number, label: string) {
  if (!onProgress) return;
  try {
    await onProgress(percent, `${label}… ${percent}%`);
  } catch {
    /* لا تُفشل المهمة بسبب الإشعارات */
  }
}

/* ------------------------- توليد صورة/فيديو ------------------------- */

export interface GenerationOutcome {
  /** لا توجد مفاتيح نشطة إطلاقًا — رسالة موجهة للمستخدم (مواصفة 6.2) */
  noKeys: boolean;
  task: TaskRecord | null;
}

export async function runGeneration(opts: {
  type: "image" | "video";
  model: string;
  prompt: string;
  params: GenerationInput;
  waitSeconds: number;
  onProgress?: ProgressCallback;
}): Promise<GenerationOutcome> {
  const def = resolveModel(opts.model);
  if (!def || def.type !== opts.type) {
    throw new Error(
      def
        ? `الموديل ${def.canonical} ليس من نوع ${opts.type === "image" ? "صور" : "فيديو"}`
        : `موديل غير معروف: ${opts.model} — المتاح: gpt-image-2-6/flare-text-to-image و grok-imagine-video-1-5-preview`
    );
  }
  const candidates = await getKeyPool(def.providers);
  if (candidates.length === 0) return { noKeys: true, task: null };

  // نسجّل المهمة في Turso قبل أي نداء خارجي — حتى لو انقطع الاتصال تبقى قابلة للتتبع (مواصفة 6.3)
  const taskId = randomUUID();
  await insertTask({
    id: taskId,
    provider: null,
    model: def.canonical,
    type: opts.type,
    prompt: opts.prompt,
    paramsJson: JSON.stringify(opts.params),
    status: "pending",
  });

  let attempts: AttemptRecord[] = [];
  let task = await getTask(taskId);
  if (!task) throw new Error("تعذر تسجيل المهمة في قاعدة البيانات");
  const bind = await bindTask(task, candidates, 0, attempts);

  if (bind.paramsError) {
    await updateTask(taskId, { status: "failed", errorMessage: `معطيات الطلب غير صالحة: ${bind.paramsError}` });
    return { noKeys: false, task: await getTask(taskId) };
  }
  if (bind.completedUrls) {
    return { noKeys: false, task: await getTask(taskId) };
  }
  if (!bind.bound) {
    // فشل الإنشاء على كل المفاتيح → المهمة تبقى processing (وليست failed)
    // برسالة داخلية «بانتظار توفر مفتاح صالح…» وتُعاد المحاولة تلقائيًا مع كل get_task (مواصفة 4.3.3)
    await updateTask(taskId, { status: "processing", errorMessage: "بانتظار توفر مفتاح صالح…" });
    return { noKeys: false, task: await getTask(taskId) };
  }

  const label = opts.type === "image" ? "قيد التوليد" : "قيد التوليد";
  const result = await waitForResult(taskId, bind.bound, bind.attempts, opts.waitSeconds, opts.onProgress, label);
  return { noKeys: false, task: result };
}

/**
 * نافذة الانتظار: استعلم المزود كل 3 ثوانٍ وبث تقدمًا حيًا (مواصفة 6.5/6.6)
 * عند فشل مفتاح/رصيد في المنتصف → إعادة إنشاء نفس المهمة على المفتاح التالي
 */
async function waitForResult(
  taskId: string,
  bound: { key: ApiKeyRecord; providerTaskId: string },
  attempts: AttemptRecord[],
  waitSeconds: number,
  onProgress: ProgressCallback | undefined,
  label: string
): Promise<TaskRecord> {
  const windowMs = Math.max(0, waitSeconds) * 1000;
  const started = Date.now();
  let current = bound;
  while (Date.now() - started <= windowMs) {
    await sleep(3_000);
    const adapter: AnyAdapter = ADAPTERS[current.key.provider as ProviderId] ?? kieAdapter;
    try {
      const r = await adapter.checkTask(current.key, current.providerTaskId);
      if (r.status === "completed" && r.urls?.length) {
        await updateTask(taskId, { status: "completed", progress: 100, resultUrls: r.urls });
        return (await getTask(taskId))!;
      }
      if (r.status === "failed") {
        const msg = r.error || "";
        if (KEYISH_FAIL.test(msg)) {
          // المزود أعلن فشلًا بسبب مفتاح/رصيد → إعادة إنشاء نفس المهمة على المفتاح التالي
          // واستمرار دون توقف — العميل يرى «قيد المعالجة» فقط (مواصفة 4.3.2)
          const task = (await getTask(taskId))!;
          const rebind = await rebindFromCurrent(task, current.key.id, attempts);
          attempts = rebind.attempts;
          if (rebind.paramsError) {
            await updateTask(taskId, { status: "failed", errorMessage: `معطيات الطلب غير صالحة: ${rebind.paramsError}` });
            return (await getTask(taskId))!;
          }
          if (rebind.bound) {
            current = rebind.bound;
            continue; // استمر بنفس task_id على المفتاح الجديد داخل نفس النافذة
          }
          // لا مفاتيح متاحة الآن → بانتظار مفتاح صالح (تُعاد المحاولة مع get_task)
          await updateTask(taskId, { status: "processing", errorMessage: "بانتظار توفر مفتاح صالح…" });
          return (await getTask(taskId))!;
        }
        // فشل حقيقي (انتهاك سياسة/معطيات) → failed (مواصفة 6.6)
        await updateTask(taskId, { status: "failed", errorMessage: msg || "فشل التوليد لدى المزود" });
        return (await getTask(taskId))!;
      }
      // ما زالت جارية → حدّث التقدم وبثّه
      const pct = estimateProgress(Date.now() - started, windowMs, r.progress);
      await updateTask(taskId, { status: "processing", progress: pct });
      await notifyProgress(onProgress, pct, label);
    } catch (e) {
      // فشل استعلام المزود
      if (isProviderError(e) || e instanceof Error) {
        const cls = isProviderError(e)
          ? classifyProviderError(e.status, e.message)
          : "temporary";
        if (cls === "disabled" || cls === "exhausted") {
          // المفتاح مُشطب أثناء المعالجة → انتقل للتالي فورًا
          const task = (await getTask(taskId))!;
          const rebind = await rebindFromCurrent(task, current.key.id, attempts);
          attempts = rebind.attempts;
          if (rebind.bound) { current = rebind.bound; continue; }
          await updateTask(taskId, { status: "processing", errorMessage: "بانتظار توفر مفتاح صالح…" });
          return (await getTask(taskId))!;
        }
        // مؤقت (شبكة/429/5xx) → استمر بالاستعلام حتى نهاية النافذة
      }
    }
  }
  // انتهت النافذة والنتيجة لم تظهر → المهمة تبقى processing والعميل يتابع بـ get_task (مواصفة 6.7)
  const t = await getTask(taskId);
  if (t && t.status === "processing" && t.progress < 5) await updateTask(taskId, { progress: 5 });
  return (await getTask(taskId)) ?? t!;
}

/**
 * get_task → refreshTask: المهمة الجارية تُحدَّث حية من المزود مع نفس منطق
 * التبديل/إعادة المحاولة أعلاه (مواصفة 6)
 */
export async function refreshTask(taskId: string): Promise<TaskRecord | null> {
  const t = await getTask(taskId);
  if (!t) return null;
  if (t.type === "merge") return refreshMergeTask(t);
  if (t.status === "completed" || t.status === "failed") return t;

  const def = resolveModel(t.model);
  if (!def) return t;
  let attempts: AttemptRecord[] = Array.isArray(t.attempts)
    ? (t.attempts as AttemptRecord[])
    : [];

  if (!t.providerTaskId) {
    // مهمة لم ترتبط بمزود بعد (فشلت على كل المفاتيح سابقًا)
    // إعادة المحاولة تلقائيًا مع كل get_task بعد تهدئة ~45 ثانية (مواصفة 4.3.3)
    const lastTouch = Date.parse(t.updatedAt) || 0;
    if (Date.now() - lastTouch < RETRY_COOLDOWN_MS) return t;
    const task = (await getTask(taskId))!;
    const bind = await bindTask(task, await getKeyPool(def.providers), 0, attempts);
    attempts = bind.attempts;
    if (bind.paramsError) {
      await updateTask(taskId, { status: "failed", errorMessage: `معطيات الطلب غير صالحة: ${bind.paramsError}` });
      return await getTask(taskId);
    }
    if (bind.completedUrls) return await getTask(taskId);
    if (!bind.bound) {
      await updateTask(taskId, { status: "processing", errorMessage: "بانتظار توفر مفتاح صالح…" });
      return await getTask(taskId);
    }
    return singleCheck(taskId, bind.bound, attempts);
  }

  // مهمة مربوطة بمزود — استعلام واحد حيّ
  const key = t.keyId ? await getKeyById(t.keyId) : null;
  if (!key || key.status === "disabled") {
    // حُذف المفتاح أو عُطّل يدويًا → أعد الربط من البداية
    const bind = await rebindFromCurrent(t, key?.id ?? null, attempts);
    attempts = bind.attempts;
    if (bind.bound) return singleCheck(taskId, bind.bound, attempts);
    await updateTask(taskId, { status: "processing", errorMessage: "بانتظار توفر مفتاح صالح…" });
    return await getTask(taskId);
  }
  return singleCheck(taskId, { key, providerTaskId: t.providerTaskId }, attempts);
}

/** استعلام واحد من المزود ومعالجة النتيجة ضمن منطق التبديل (يستخدمه get_task) */
async function singleCheck(
  taskId: string,
  bound: { key: ApiKeyRecord; providerTaskId: string },
  attempts: AttemptRecord[]
): Promise<TaskRecord> {
  const adapter: AnyAdapter = ADAPTERS[bound.key.provider as ProviderId] ?? kieAdapter;
  const t = (await getTask(taskId))!;
  try {
    const r = await adapter.checkTask(bound.key, bound.providerTaskId);
    if (r.status === "completed" && r.urls?.length) {
      await updateTask(taskId, { status: "completed", progress: 100, resultUrls: r.urls });
    } else if (r.status === "failed") {
      const msg = r.error || "";
      if (KEYISH_FAIL.test(msg)) {
        // فشل مفتاح/رصيد → أعد الربط على التالي (صمت تام من وجهة نظر العميل)
        const rebind = await rebindFromCurrent(t, bound.key.id, attempts);
        if (rebind.bound) {
          const inner = await singleCheck(taskId, rebind.bound, rebind.attempts);
          return inner;
        }
        await updateTask(taskId, { status: "processing", errorMessage: "بانتظار توفر مفتاح صالح…" });
      } else {
        await updateTask(taskId, { status: "failed", errorMessage: msg || "فشل التوليد لدى المزود" });
      }
    } else {
      // ما زالت جارية — حدّث التقدم فقط
      const pct = typeof r.progress === "number" && r.progress > 0 ? Math.min(99, Math.round(r.progress)) : Math.max(t.progress, 5);
      await updateTask(taskId, { status: "processing", progress: pct });
    }
  } catch (e) {
    if (isProviderError(e)) {
      const cls = classifyProviderError(e.status, e.message);
      if (cls === "disabled" || cls === "exhausted") {
        const rebind = await rebindFromCurrent(t, bound.key.id, attempts);
        if (rebind.bound) return singleCheck(taskId, rebind.bound, rebind.attempts);
        await updateTask(taskId, { status: "processing", errorMessage: "بانتظار توفر مفتاح صالح…" });
      }
      // temporary → اتركها processing — الطلب التالي يُحدّثها
    }
  }
  return (await getTask(taskId)) ?? t;
}

/* ------------------------------ دمج الفيديو ------------------------------ */

/** قفل في الذاكرة حتى لا يتزامن process مع get_task (مواصفة 7.3.3) */
const g = globalThis as unknown as { __mergeProcessInFlight?: Set<string> };
const processInFlight: Set<string> = (g.__mergeProcessInFlight ??= new Set());

/** إطلاق process خلفيًا وبمرة واحدة فقط لكل مهمة */
function fireProcessInBackground(jobId: string) {
  if (processInFlight.has(jobId)) return;
  processInFlight.add(jobId);
  void mergerProcess(jobId)
    .catch(() => {
      /* الأخطاء المعلنة ستظهر عبر استعلام الحالة؛ أخطاء الشبكة مؤقتة */
    })
    .finally(() => processInFlight.delete(jobId));
}

export interface MergeOutcome {
  /** رد فوري يُعرض للمستخدم دون إنشاء مهمة (تحقق فاشل) */
  rejectMessage?: string;
  task?: TaskRecord | null;
}

/** دمج عدة مقاطع — تدفق runMerge (مواصفة 7.3) */
export async function runMerge(opts: {
  urls?: string[];
  taskIds?: string[];
  waitSeconds: number;
  onProgress?: ProgressCallback;
}): Promise<MergeOutcome> {
  // حلّ task_ids من قاعدة البيانات بالترتيب (مهام فيديو مكتملة فقط) ثم urls المباشرة بعدها
  const resolved: string[] = [];
  const failures: string[] = [];
  for (const tid of opts.taskIds ?? []) {
    const t = await getTask(tid);
    if (!t) { failures.push(`${tid}: مهمة غير موجودة`); continue; }
    if (t.type !== "video" || t.status !== "completed" || !t.resultUrls.length) {
      failures.push(`${tid}: ليست مهمة فيديو مكتملة`);
      continue;
    }
    resolved.push(...t.resultUrls);
  }
  const direct = (opts.urls ?? []).map((u) => u.trim()).filter(Boolean);
  const all = [...resolved, ...direct];

  // تحقق صارم (مواصفة 7.3.1) — رسائل عربية مطابقة للبرومبت
  if (all.length < 2) {
    return {
      rejectMessage:
        "❌ الدمج يحتاج مقطعَين على الأقل. مرّر urls (روابط مباشرة) أو task_ids لمهام مكتملة." +
        (failures.length ? `\nمعرّفات فاشلة:\n${failures.map((f) => `• ${f}`).join("\n")}` : ""),
    };
  }
  if (all.length > 10) {
    return { rejectMessage: "❌ أقصى عدد مقاطع للدمج هو 10 (خدمة الدمج تقبل 10 مقاطع كحد أقصى)." };
  }
  const invalid = all.filter((u) => !/^https?:\/\/.+/i.test(u));
  if (invalid.length) {
    return { rejectMessage: `❌ الروابط يجب أن تكون روابط http/https مباشرة ووصولة عامًا. روابط غير صالحة:\n${invalid.map((u) => `• ${u}`).join("\n")}` };
  }
  if (failures.length) {
    return {
      rejectMessage:
        "❌ فشل حل بعض معرّفات المهام:\n" +
        failures.map((f) => `• ${f}`).join("\n") +
        "\nمرّر task_ids لمهام فيديو مكتملة فقط.",
    };
  }

  // نسجّل مهمة الدمج في Turso أولًا (مواصفة 7.3.2)
  const taskId = randomUUID();
  await insertTask({
    id: taskId,
    provider: "merger",
    model: "video-merger",
    type: "merge",
    prompt: `دمج ${all.length} مقاطع بالترتيب`,
    paramsJson: JSON.stringify({ videos: all }),
    status: "pending",
  });

  let jobId: string;
  try {
    const job = await mergerCreateJob(all);
    jobId = job.jobId;
    await updateTask(taskId, { providerTaskId: jobId, status: "processing", progress: 3 });
  } catch (e) {
    // خطأ HTTP معلن من الخدمة = فشل حتمي فوري — لا إعادة محاولة (مواصفة 7.3.5)
    const msg = e instanceof MergerHttpError ? e.message : `تعذر إنشاء مهمة الدمج: ${(e as Error).message}`;
    await updateTask(taskId, { status: "failed", errorMessage: msg });
    return { task: await getTask(taskId) };
  }

  // أطلق process خلفيًا وبمرة واحدة فقط (مواصفة 7.3.3)
  fireProcessInBackground(jobId);

  // نافذة الانتظار: استعلم كل 3 ثوانٍ وبث تقدمًا (مواصفة 7.3.4)
  const windowMs = Math.max(0, opts.waitSeconds) * 1000;
  const started = Date.now();
  while (Date.now() - started <= windowMs) {
    await sleep(3_000);
    try {
      const state = await mergerGetJob(jobId);
      if (state.status === "done") {
        const url = state.videoUrl || state.downloadUrl || mergerFallbackVideoUrl(jobId);
        await updateTask(taskId, { status: "completed", progress: 100, resultUrls: [url] });
        return { task: await getTask(taskId) };
      }
      await updateTask(taskId, { status: "processing", progress: Math.max(3, state.progress) });
      await notifyProgress(opts.onProgress, Math.max(3, state.progress), "قيد الدمج");
    } catch (e) {
      if (e instanceof MergerHttpError) {
        // فشل معلن أو 404 = نهائي (مواصفة 7.3.5/7.3.6)
        await updateTask(taskId, { status: "failed", errorMessage: e.message });
        return { task: await getTask(taskId) };
      }
      // خطأ شبكتنا مؤقت → استمر بالاستعلام حتى انتهاء النافذة
    }
  }
  return { task: await getTask(taskId) };
}

/** get_task لمهمة دمج — تحديث من GET /api/jobs/{id} (مواصفة 7.3.6) */
async function refreshMergeTask(t: TaskRecord): Promise<TaskRecord> {
  if (t.status === "completed" || t.status === "failed") return t;
  if (!t.providerTaskId) {
    // لم تُنشأ مهمة الخدمة بعد (فشل الإنشاء سابقًا بسبب شبكة) → أعد المحاولة
    const videos = (JSON.parse(t.paramsJson || "{}") as { videos?: string[] }).videos ?? [];
    try {
      const job = await mergerCreateJob(videos);
      await updateTask(t.id, { providerTaskId: job.jobId, status: "processing", progress: 3 });
      fireProcessInBackground(job.jobId);
    } catch (e) {
      const msg = e instanceof MergerHttpError ? e.message : `تعذر إنشاء مهمة الدمج: ${(e as Error).message}`;
      if (e instanceof MergerHttpError) {
        await updateTask(t.id, { status: "failed", errorMessage: msg });
        return (await getTask(t.id))!;
      }
      // شبكة مؤقتة — اتركها processing
    }
    return (await getTask(t.id)) ?? t;
  }
  // إن كانت processing ولم يُنفَّذ process بعد فنفّذه الآن (مواصفة 7.3.6)
  fireProcessInBackground(t.providerTaskId);
  try {
    const state = await mergerGetJob(t.providerTaskId);
    if (state.status === "done") {
      const url = state.videoUrl || state.downloadUrl || mergerFallbackVideoUrl(t.providerTaskId);
      await updateTask(t.id, { status: "completed", progress: 100, resultUrls: [url] });
    } else {
      await updateTask(t.id, { status: "processing", progress: Math.max(3, state.progress) });
    }
  } catch (e) {
    if (e instanceof MergerHttpError) {
      await updateTask(t.id, { status: "failed", errorMessage: e.message });
    }
    // أخطاء الشبكة مؤقتة — تبقى processing
  }
  return (await getTask(t.id)) ?? t;
}
