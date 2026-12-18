/* بذر مفتاح المحاكي التجريبي في لوحة التحكم (يُنفذ بعد إقلاع التطبيق) — آمن للتكرار */
const BASE = process.env.APP_BASE || "http://localhost:3000";
const LABEL = "مفتاح تجريبي (محاكاة kie.ai)";
const KEY = "kie-demo-trial";

(async () => {
  // انتظار إقلاع التطبيق
  for (let i = 0; i < 90; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  const cur = await (await fetch(`${BASE}/api/keys`)).json();
  if ((cur.keys || []).some((k) => k.label === LABEL)) {
    console.log("[seed] المفتاح التجريبي موجود بالفعل ✓");
    return;
  }
  const res = await fetch(`${BASE}/api/keys`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "kie", api_key: KEY, label: LABEL }),
  });
  const out = await res.json();
  if (!res.ok) {
    console.error("[seed] فشل البذر:", out.error || res.status);
    process.exit(1);
  }
  console.log("[seed] أُضيف المفتاح التجريبي ✓");
})().catch((e) => {
  console.error("[seed] خطأ:", e.message);
  process.exit(1);
});
