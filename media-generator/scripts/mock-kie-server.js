/* ============================================================================
 * خادم تجريبي (Mock) يحاكي واجهة kie.ai Jobs API بأشكالها الحقيقية الموثقة —
 * مفيد لاختبار التبديل التسلسلي ورسائل التقدم محليًا دون استهلاك رصيد.
 * التشغيل: node scripts/mock-kie-server.js  (يتطلب ffmpeg في النظام)
 * متغيرات اختيارية:
 *   MOCK_ASSET_DIR     → مجلد فيه clip1.mp4/clip2.mp4/generated.png مجهزة مسبقًا (استضافة بلا ffmpeg)
 *   MOCK_PUBLIC_BASE   → أساس الروابط في النتائج (افتراضيًا http://localhost:PORT) —
 *                        مفيد عند تشغيله خلف وكيل/نطاق عام
 * المفاتيح التجريبية حسب قيمة Authorization:
 *   kie-bad-first    → 401 Invalid API key            (فئة disabled)
 *   kie-empty-402    → 402 Credits insufficient       (فئة exhausted)
 *   kie-mid-fail     → تنجح createTask ثم تفشل المهمة بعد ~2.5 ثانية بسبب رصيد (4.3.2)
 *   أي قيمة أخرى     → تدفق نجاح كامل (صور ~6 ث، فيديو ~40 ث أو ~12 ث إن تضمن الوصف "fast")
 * ========================================================================== */
const http = require("node:http");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const PORT = parseInt(process.env.MOCK_PORT || "3999", 10);
const TMP = "/tmp/mock-kie-media";
fs.mkdirSync(TMP, { recursive: true });
const ASSET_DIR = process.env.MOCK_ASSET_DIR || "";
const PUBLIC_BASE = (process.env.MOCK_PUBLIC_BASE || `http://localhost:${PORT}`).replace(/\/+$/, "");

function gen(args, file) {
  execFileSync("ffmpeg", ["-y", ...args, file], { stdio: "ignore" });
}

// مقاطع مميزة للتحقق من ترتيب الدمج: مقطع أحمر 3 ث (نغمة 440) ثم أزرق 1 ث (نغمة 880)
const CLIP1 = path.join(ASSET_DIR || TMP, "clip1.mp4");
const CLIP2 = path.join(ASSET_DIR || TMP, "clip2.mp4");
const IMG = path.join(ASSET_DIR || TMP, "generated.png");
if (ASSET_DIR) {
  // وضع الاستضافة: أصول مجهزة مسبقًا — لا حاجة لـ ffmpeg في وقت التشغيل
  for (const f of [CLIP1, CLIP2, IMG]) {
    if (!fs.existsSync(f)) throw new Error(`[mock-kie] أصل مفقود في MOCK_ASSET_DIR: ${f}`);
  }
} else {
  gen(["-f", "lavfi", "-i", "color=c=0xd32222:size=320x240:rate=30:duration=3", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest"], CLIP1);
  gen(["-f", "lavfi", "-i", "color=c=0x2222ee:size=640x360:rate=30:duration=1", "-f", "lavfi", "-i", "sine=frequency=880:duration=1", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest"], CLIP2);
  gen(["-f", "lavfi", "-i", "color=c=0x22d3ee:size=256x256:duration=0.04", "-frames:v", "1"], IMG);
}

const jobs = new Map(); // taskId → {model, urls, state, failAt, doneAt, created, durationMs}

function bearer(req) {
  const h = req.headers["authorization"] || "";
  return h.replace(/^Bearer\s+/i, "").trim();
}

function createTask(key, body) {
  const id = `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const model = body.model || "";
  const prompt = String(body.input?.prompt || "");
  if (key === "kie-bad-first") {
    return { code: 401, msg: "Invalid API key", data: null };
  }
  if (key === "kie-empty-402") {
    return { code: 402, msg: "Credits insufficient : Your current balance isn't enough to run this request. Please top up to continue.", data: null };
  }
  if (key === "kie-mid-fail") {
    jobs.set(id, { model, prompt, failAt: Date.now() + 2500, created: Date.now(), durationMs: 2500 });
    return { code: 200, msg: "success", data: { taskId: id } };
  }
  // المفتاح الصالح
  let urls, durationMs;
  if (model.includes("image")) {
    urls = [`${PUBLIC_BASE}/generated/img-${id}.png`];
    durationMs = 12000; // بطيء بما يكفي لإرسال عدة إشعارات تقدم قبل الاكتمال
  } else {
    // اختيار المقطع حتمي من علامة في الوصف (وليس عدادًا) — «الأول» → clip1 و«الثاني» → clip2
    const which = /الثاني/.test(prompt) ? 2 : 1;
    urls = [`${PUBLIC_BASE}/clips/clip${which}.mp4`];
    durationMs = /fast/i.test(prompt) ? 12000 : 40000; // وصف يحتوي fast → فيديو أسرع
  }
  jobs.set(id, { model, prompt, urls, doneAt: Date.now() + durationMs, created: Date.now(), durationMs });
  return { code: 200, msg: "success", data: { taskId: id } };
}

function recordInfo(taskId) {
  const j = jobs.get(taskId);
  if (!j) return { code: 422, msg: "recordInfo is null", data: null };
  if (j.failAt && Date.now() >= j.failAt) {
    return {
      code: 200,
      msg: "success",
      data: { taskId, state: "fail", failCode: "402", failMsg: "Insufficient credits : balance too low to complete generation" },
    };
  }
  if (j.doneAt && Date.now() >= j.doneAt) {
    return {
      code: 200,
      msg: "success",
      data: {
        taskId,
        state: "success",
        resultJson: JSON.stringify({ resultUrls: j.urls }), // نص كما يفعله kie فعلًا
        failCode: "",
        failMsg: "",
        costTime: Math.round(j.durationMs / 1000),
      },
    };
  }
  const elapsed = Date.now() - j.created;
  const pct = Math.min(95, Math.round((elapsed / j.durationMs) * 100));
  return { code: 200, msg: "success", data: { taskId, state: "generating", progress: pct } };
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (req.method === "GET" && url.pathname.startsWith("/generated/")) {
    res.writeHead(200, { "Content-Type": "image/png" });
    return res.end(fs.readFileSync(IMG));
  }
  if (req.method === "GET" && url.pathname.startsWith("/clips/")) {
    res.writeHead(200, { "Content-Type": "video/mp4" });
    return res.end(fs.readFileSync(url.pathname.endsWith("clip2.mp4") ? CLIP2 : CLIP1));
  }
  if (req.method === "GET" && url.pathname === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(
      `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>محاكي kie.ai</title>` +
      `<style>body{font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}main{max-width:38rem;padding:2rem;line-height:1.9}code{background:#1e293b;padding:.15rem .45rem;border-radius:.35rem;color:#7dd3fc;direction:ltr;display:inline-block}h1{color:#38bdf8}</style></head>` +
      `<body><main><h1>🤖 محاكي kie.ai يعمل</h1>` +
      `<p>هذا خادم محاكاة لواجهة <b>kie.ai Jobs API</b> — يغذي لوحة التحكم وخادم MCP بالتوليد التجريبي دون رصيد حقيقي، ويقدم أصولًا جاهزة لاختبار الدمج.</p>` +
      `<p>المسارات: <code>POST /api/v1/jobs/createTask</code> و<code>GET /api/v1/jobs/recordInfo?taskId=…</code> والأصول <code>/generated/*.png</code> و<code>/clips/*.mp4</code>.</p>` +
      `<p>مفاتيح الاختبار: <code>kie-bad-first</code> و<code>kie-empty-402</code> و<code>kie-mid-fail</code> — وأي قيمة أخرى تعطي تدفق نجاح كامل.</p>` +
      `</main></body></html>`
    );
  }
  if (req.method === "POST" && url.pathname === "/api/v1/jobs/createTask") {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(raw); } catch {}
      const out = createTask(bearer(req), body);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(out));
    });
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/v1/jobs/recordInfo") {
    const out = recordInfo(url.searchParams.get("taskId") || "");
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify(out));
  }
  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "not found" }));
});

server.listen(PORT, () => {
  console.log(`[mock-kie] يحاكي kie.ai على http://localhost:${PORT}`);
  console.log(`[mock-kie] مقاطع: clip1 (أحمر 3ث) + clip2 (أزرق 1ث) — مفاتيح: kie-bad-first / kie-empty-402 / kie-mid-fail / أي مفتاح آخر صالح`);
});
