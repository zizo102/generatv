"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/* ============================================================================
 * لوحة التحكم (مواصفة 9) — ثلاث بطاقات: مدير المفاتيح، لوحة المهام، ربط السيرفر
 * + هيدر يعرض حالة /api/health — واجهة عربية RTL بالكامل
 * ========================================================================== */

type Health = {
  ok: boolean;
  database: string;
  mcpEndpoint: string;
  models: { canonical: string; type: string; providers: string[] }[];
  merger: { base: string; healthy: boolean };
  authRequired: boolean;
};

type KeyRow = {
  id: string;
  provider: string;
  label: string;
  maskedKey: string;
  status: "active" | "exhausted" | "disabled";
  usage_count: number;
  success_count: number;
  fail_count: number;
  last_used_at: string | null;
  last_error: string | null;
  created_at: string;
};

type TaskRow = {
  id: string;
  type: "image" | "video" | "merge";
  status: "pending" | "processing" | "completed" | "failed";
  progress: number;
  model: string;
  prompt: string;
  resultUrls: string[];
  error_message: string | null;
  attempts: unknown[];
  created_at: string;
};

const PROVIDER_NAMES: Record<string, string> = { kie: "kie.ai", cometapi: "CometAPI" };
const TYPE_AR: Record<string, string> = { image: "صورة", video: "فيديو", merge: "دمج" };
const STATUS_AR: Record<string, string> = {
  active: "نشط",
  exhausted: "مستنزف",
  disabled: "معطّل",
  pending: "بالانتظار",
  processing: "قيد المعالجة",
  completed: "مكتملة",
  failed: "فاشلة",
};

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("ar", { hour12: false });
  } catch {
    return iso;
  }
}

function statusClass(status: string): string {
  switch (status) {
    case "active":
    case "completed":
      return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
    case "exhausted":
      return "bg-amber-500/15 text-amber-300 border-amber-500/30";
    case "disabled":
    case "failed":
      return "bg-rose-500/15 text-rose-300 border-rose-500/30";
    default:
      return "bg-sky-500/15 text-sky-300 border-sky-500/30";
  }
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    /* المتصفح رفض النسخ — يتوفر النص للتحديد اليدوي */
  }
}

/* ------------------------------ مدير المفاتيح ------------------------------ */

function KeysCard({ onChange }: { onChange?: () => void }) {
  const [keys, setKeys] = useState<KeyRow[]>([]);
  const [provider, setProvider] = useState("kie");
  const [label, setLabel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/keys", { cache: "no-store" });
      const data = await res.json();
      setKeys(data.keys ?? []);
    } catch {
      /* الشبكة ستُعاد محاولتها مع التحديث التالي */
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function addKey(e: React.FormEvent) {
    e.preventDefault();
    if (!apiKey.trim() || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, api_key: apiKey.trim(), label: label.trim() || undefined }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "تعذر إضافة المفتاح");
      setMsg({ kind: "ok", text: "تمت إضافة المفتاح بنجاح" });
      setApiKey("");
      setLabel("");
      await load();
      onChange?.();
    } catch (err) {
      setMsg({ kind: "err", text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function toggleStatus(k: KeyRow) {
    await fetch(`/api/keys/${k.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: k.status === "disabled" ? "active" : "disabled" }),
    });
    await load();
  }

  async function removeKey(k: KeyRow) {
    if (!confirm(`حذف مفتاح «${k.label || k.maskedKey}» (${PROVIDER_NAMES[k.provider] ?? k.provider})؟`)) return;
    await fetch(`/api/keys/${k.id}`, { method: "DELETE" });
    await load();
  }

  return (
    <section className="card p-5 flex flex-col gap-4">
      <h2 className="text-lg font-extrabold flex items-center gap-2">
        <span className="text-2xl">🔑</span> مدير المفاتيح
      </h2>

      {/* نص توضيحي ثابت أعلى القائمة (مواصفة 9أ) */}
      <p className="text-[13px] leading-6 text-slate-300 bg-sky-500/10 border border-sky-500/20 rounded-lg p-3">
        أضف عدة مفاتيح لكل مزود — التجربة تسلسلية (أول مفتاح ثم التالي ثم التالي) مع تبديل فوري تلقائي عند أي خطأ أو
        نفاد رصيد دون توقف.
      </p>

      <form onSubmit={addKey} className="flex flex-col gap-2">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <select className="field" value={provider} onChange={(e) => setProvider(e.target.value)}>
            <option value="kie">kie.ai</option>
            <option value="cometapi">CometAPI</option>
          </select>
          <input
            className="field"
            placeholder="تسمية اختيارية (مثال: المفتاح الرئيسي)"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </div>
        <input
          className="field"
          dir="ltr"
          placeholder="مفتاح API"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          required
        />
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "جارٍ الإضافة…" : "إضافة مفتاح"}
        </button>
        {msg && (
          <p className={`text-[13px] ${msg.kind === "ok" ? "text-emerald-300" : "text-rose-300"}`}>{msg.text}</p>
        )}
      </form>

      <div className="flex flex-col gap-2">
        {keys.length === 0 && <p className="text-sm text-slate-400">لا توجد مفاتيح بعد.</p>}
        {keys.map((k) => (
          <div key={k.id} className="border border-slate-700/50 rounded-xl p-3 bg-slate-950/40 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap">
                <span dir="ltr" className="font-mono text-[13px] text-slate-200">{k.maskedKey}</span>
                <span className="text-[11px] px-2 py-0.5 rounded-full border border-slate-600/50 text-slate-300">
                  {PROVIDER_NAMES[k.provider] ?? k.provider}
                </span>
                <span className={`text-[11px] px-2 py-0.5 rounded-full border ${statusClass(k.status)}`}>
                  {STATUS_AR[k.status]}
                </span>
                {k.label && <span className="text-[12px] text-slate-400">«{k.label}»</span>}
              </div>
              <div className="flex gap-2">
                <button className="btn-ghost" onClick={() => toggleStatus(k)}>
                  {k.status === "disabled" ? "تنشيط" : "تعطيل"}
                </button>
                <button className="btn-ghost text-rose-300 border-rose-500/30 hover:border-rose-400" onClick={() => removeKey(k)}>
                  حذف
                </button>
              </div>
            </div>
            <div className="flex items-center gap-4 text-[12px] text-slate-400 flex-wrap">
              <span>استخدام: <b className="text-slate-200">{k.usage_count}</b></span>
              <span className="text-emerald-300">نجاح: <b>{k.success_count}</b></span>
              <span className="text-rose-300">فشل: <b>{k.fail_count}</b></span>
              <span>آخر استخدام: {fmtDate(k.last_used_at)}</span>
            </div>
            {k.last_error && (
              <p className="text-[12px] text-amber-300/90 leading-5 break-all" dir="auto">
                آخر خطأ: {k.last_error}
              </p>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

/* ------------------------------ لوحة المهام ------------------------------ */

function TasksCard({ refreshSignal }: { refreshSignal: number }) {
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [stats, setStats] = useState({ total: 0, completed: 0, failed: 0, processing: 0 });

  const load = useCallback(async () => {
    try {
      const [tRes, sRes] = await Promise.all([
        fetch("/api/tasks", { cache: "no-store" }),
        fetch("/api/tasks?stats=1", { cache: "no-store" }),
      ]);
      const tData = await tRes.json();
      const sData = await sRes.json();
      setTasks(tData.tasks ?? []);
      setStats(sData.stats ?? { total: 0, completed: 0, failed: 0, processing: 0 });
    } catch {
      /* تُعاد المحاولة في الدورة التالية */
    }
  }, []);

  // تحديث تلقائي كل ~5 ثوانٍ (مواصفة 9ب)
  useEffect(() => {
    load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [load, refreshSignal]);

  const statChips = [
    { label: "إجمالي", value: stats.total, cls: "text-slate-100" },
    { label: "مكتملة", value: stats.completed, cls: "text-emerald-300" },
    { label: "فاشلة", value: stats.failed, cls: "text-rose-300" },
    { label: "جارية", value: stats.processing, cls: "text-sky-300" },
  ];

  return (
    <section className="card p-5 flex flex-col gap-4">
      <h2 className="text-lg font-extrabold flex items-center gap-2">
        <span className="text-2xl">📋</span> لوحة المهام
      </h2>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {statChips.map((s) => (
          <div key={s.label} className="border border-slate-700/50 rounded-xl p-3 bg-slate-950/40 text-center">
            <div className={`text-2xl font-extrabold ${s.cls}`}>{s.value}</div>
            <div className="text-[12px] text-slate-400 mt-1">{s.label}</div>
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-2 max-h-[430px] overflow-y-auto pl-1">
        {tasks.length === 0 && <p className="text-sm text-slate-400">لا توجد مهام بعد.</p>}
        {tasks.map((t) => (
          <div key={t.id} className="border border-slate-700/50 rounded-xl p-3 bg-slate-950/40 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[13px] font-bold">{TYPE_AR[t.type]}</span>
                <span className={`text-[11px] px-2 py-0.5 rounded-full border ${statusClass(t.status)}`}>
                  {STATUS_AR[t.status]}
                </span>
                <span className="text-[11px] text-slate-500 font-mono" dir="ltr">{t.model}</span>
              </div>
              <span className="text-[11px] text-slate-500" title={t.id}>محاولات: {Array.isArray(t.attempts) ? t.attempts.length : 0}</span>
            </div>
            {t.prompt && <p className="text-[12px] text-slate-300 leading-5" dir="auto">{t.prompt.slice(0, 140)}</p>}
            {(t.status === "processing" || t.status === "pending") && (
              <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-l from-cyan-400 to-violet-500 transition-all duration-500"
                  style={{ width: `${Math.min(100, Math.max(3, t.progress))}%` }}
                />
              </div>
            )}
            {t.status === "completed" && t.resultUrls.length > 0 && (
              <div className="flex gap-2 flex-wrap">
                {t.resultUrls.slice(0, 3).map((u, i) => (
                  <a
                    key={i}
                    href={u}
                    target="_blank"
                    rel="noreferrer"
                    className="btn-ghost text-cyan-300 border-cyan-500/30 hover:border-cyan-400"
                  >
                    فتح الرابط {t.resultUrls.length > 1 ? i + 1 : "↗"}
                  </a>
                ))}
              </div>
            )}
            {t.status === "failed" && t.error_message && (
              <p className="text-[12px] text-rose-300 leading-5" dir="auto">الخطأ: {t.error_message}</p>
            )}
            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span dir="ltr">{t.id.slice(0, 13)}…</span>
              <span>{fmtDate(t.created_at)}</span>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ------------------------------ ربط السيرفر ------------------------------ */

function ConnectCard({ health }: { health: Health | null }) {
  const [tab, setTab] = useState<"chatgpt" | "claude" | "cursor">("chatgpt");
  const [copied, setCopied] = useState("");
  const [origin, setOrigin] = useState("");

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const mcpUrl = `${origin}/mcp`;

  function buildJson(): string {
    const withAuth = Boolean(health?.authRequired);
    const server: Record<string, unknown> = { url: mcpUrl };
    if (tab === "claude") server.type = "http";
    if (withAuth) server.headers = { Authorization: `Bearer <MCP_ACCESS_TOKEN>` };
    return JSON.stringify({ mcpServers: { "media-generator": server } }, null, 2);
  }

  async function doCopy(text: string, what: string) {
    await copyText(text);
    setCopied(what);
    setTimeout(() => setCopied(""), 1600);
  }

  const TABS = [
    { id: "chatgpt", label: "ChatGPT / GPT Agents" },
    { id: "claude", label: "Claude Desktop" },
    { id: "cursor", label: "Cursor / Windsurf / Cline" },
  ] as const;

  const TOOLS = [
    { name: "generate_image", desc: "توليد صور من وصف نصي بموديل gpt-image-2-6/flare-text-to-image" },
    { name: "generate_video", desc: "توليد فيديو بصوت متزامن أصلي بموديل grok-imagine-video-1-5-preview" },
    { name: "merge_videos", desc: "دمج عدة مقاطع في فيديو واحد بالترتيب المطلوب (urls أو task_ids)" },
    { name: "get_task", desc: "تتبع أي مهمة جارية حتى الاكتمال واسترجاع روابط النتائج" },
    { name: "list_media", desc: "استرجاع أحدث الوسائط المولدة المخزنة بروابطها" },
  ];

  return (
    <section className="card p-5 flex flex-col gap-4">
      <h2 className="text-lg font-extrabold flex items-center gap-2">
        <span className="text-2xl">🔌</span> ربط السيرفر
      </h2>

      <div>
        <label className="text-[12px] text-slate-400 mb-1 block">رابط خادم MCP (جاهز للنسخ)</label>
        <div className="flex gap-2">
          <input className="field font-mono text-[12px]" dir="ltr" readOnly value={mcpUrl} onFocus={(e) => e.target.select()} />
          <button className="btn-primary whitespace-nowrap" onClick={() => doCopy(mcpUrl, "url")}>
            {copied === "url" ? "تم ✓" : "نسخ"}
          </button>
        </div>
        {health?.authRequired && (
          <p className="text-[12px] text-amber-300 mt-1">
            الخادم محمي برمز Bearer (MCP_ACCESS_TOKEN) — أضفه في رؤوس الاتصال.
          </p>
        )}
      </div>

      <div className="flex gap-2 flex-wrap">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`px-3 py-1.5 rounded-lg text-[12px] border transition-colors ${
              tab === t.id
                ? "bg-cyan-500/15 border-cyan-400/40 text-cyan-200"
                : "border-slate-700/60 text-slate-400 hover:text-slate-200"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="relative">
        <pre
          dir="ltr"
          className="bg-slate-950/70 border border-slate-700/50 rounded-xl p-3 text-[12px] leading-5 overflow-x-auto text-emerald-200/90"
        >
          {buildJson()}
        </pre>
        <button
          className="btn-ghost absolute top-2 left-2 bg-slate-900/80"
          onClick={() => doCopy(buildJson(), "json")}
        >
          {copied === "json" ? "تم ✓" : "نسخ JSON"}
        </button>
      </div>

      {tab === "chatgpt" && (
        <p className="text-[12px] text-slate-400 leading-6">
          في ChatGPT: <b>Settings → Connectors → Create → Custom MCP server</b> وضع الرابط أعلاه في خانة «Server URL».
        </p>
      )}
      {tab === "claude" && (
        <p className="text-[12px] text-slate-400 leading-6">
          ضع الـ JSON أعلاه في ملف <code dir="ltr">claude_desktop_config.json</code> (مع &quot;type&quot;: &quot;http&quot;).
        </p>
      )}
      {tab === "cursor" && (
        <p className="text-[12px] text-slate-400 leading-6">
          ضع الـ JSON أعلاه في ملف <code dir="ltr">mcp.json</code> لمشروعك (Cursor / Windsurf / Cline).
        </p>
      )}

      <div>
        <h3 className="text-[13px] font-bold text-slate-300 mb-2">الأدوات المتاحة</h3>
        <div className="flex flex-col gap-1.5">
          {TOOLS.map((t) => (
            <div key={t.name} className="flex items-start gap-2 text-[12px]">
              <span dir="ltr" className="font-mono px-2 py-0.5 rounded-md bg-slate-800/70 text-cyan-300 whitespace-nowrap">
                {t.name}
              </span>
              <span className="text-slate-400 leading-5">{t.desc}</span>
            </div>
          ))}
        </div>
      </div>

      <p className="text-[12px] leading-6 text-amber-200/90 bg-amber-500/10 border border-amber-500/20 rounded-lg p-3">
        ⚠️ الفيديو يحتاج دقائق: يعيد السيرفر task_id فورًا، ويتابَع تلقائيًا بـ get_task كل 10 ثوانٍ — وعند اكتمال المهمة
        يُعرض الرابط في الدردشة ويتوقف. أثناء الانتظار يُبَث تقدم حي (Progress notifications) حتى لا تنقطع العملية.
      </p>
    </section>
  );
}

/* ------------------------------ الصفحة ------------------------------ */

export default function Dashboard() {
  const [health, setHealth] = useState<Health | null>(null);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const loadHealth = useCallback(async () => {
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      setHealth(await res.json());
    } catch {
      setHealth(null);
    }
  }, []);

  useEffect(() => {
    loadHealth();
    timerRef.current = setInterval(loadHealth, 30_000);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [loadHealth]);

  const dbOk = health?.database === "turso-connected" || health?.database === "local-dev";

  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-800/60 bg-slate-950/40 backdrop-blur sticky top-0 z-10">
        <div className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-cyan-400 to-violet-600 flex items-center justify-center text-lg shadow-lg shadow-cyan-500/20">
              🎬
            </div>
            <div>
              <h1 className="font-extrabold text-base sm:text-lg">مولّد الوسائط — خادم MCP</h1>
              <p className="text-[11px] text-slate-400">توليد صور وفيديو بالذكاء الاصطناعي + دمج المقاطع</p>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <span
              className={`text-[12px] px-3 py-1 rounded-full border ${
                dbOk ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30" : "bg-rose-500/15 text-rose-300 border-rose-500/30"
              }`}
            >
              {dbOk ? (health?.database === "local-dev" ? "قاعدة محلية" : "Turso متصل") : "غير متصل"}
            </span>
            <span
              className={`text-[12px] px-3 py-1 rounded-full border ${
                health?.merger?.healthy
                  ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                  : "bg-slate-700/30 text-slate-400 border-slate-600/30"
              }`}
            >
              خدمة الدمج {health?.merger?.healthy ? "جاهزة" : health?.merger?.base ? "غير متصلة" : "غير مضبوطة"}
            </span>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 py-6 grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">
        <KeysCard onChange={() => setRefreshSignal((s) => s + 1)} />
        <TasksCard refreshSignal={refreshSignal} />
        <ConnectCard health={health} />
      </main>

      <footer className="max-w-7xl mx-auto px-4 pb-8 pt-2 text-center text-[12px] text-slate-500">
        media-generator-mcp v1.2.0 — الأدوات: generate_image · generate_video · merge_videos · get_task · list_media
      </footer>
    </div>
  );
}
