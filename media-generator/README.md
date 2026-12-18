# مولّد الوسائط — خادم MCP للصور والفيديو ودمج المقاطع

خادم MCP (Model Context Protocol) لتوليد الصور والفيديو بالذكاء الاصطناعي ودمج عدة مقاطع في فيديو واحد، مع لوحة إدارة عربية RTL لمتابعة المهام حية وإدارة مفاتيح API.

> هذا المشروع هو الجزء الأول (`media-generator`). خدمة الدمج نفسها في `../video-merger` — انظر README المستودع الرئيسي.

## المزايا

- **خادم MCP على المسار `/mcp`** (نقل Streamable HTTP حسب مواصفة MCP) بخمس أدوات: `generate_image` و `generate_video` و `merge_videos` و `get_task` و `list_media` — يعمل مع ChatGPT Connectors و Claude Desktop و Cursor و Windsurf و Cline.
- **تبديل مفاتيح تسلسلي صامت**: المفاتيح تُجرَّب بترتيب إضافتها الصارم، وعند أي خطأ أو نفاد رصيد ينتقل النظام فورًا للمفتاح التالي ويستأنف **نفس المهمة بنفس task_id** — نموذج الذكاء الاصطناعي لا يرى أخطاء المفاتيح أو الأرصدة أبدًا.
- **لا توقف عند نفاد الرصيد**: لو فشلت كل المفاتيح تبقى المهمة `processing` «بانتظار توفر مفتاح صالح…» وتُعاد المحاولة تلقائيًا مع كل `get_task` (بعد تهدئة ~45 ثانية) — إذا شُحن أي مفتاح تكتمل المهمة من تلقاء نفسها.
- **روابط فقط**: لا يُنزَّل أي ملف وسائط إلى السيرفر — تُخزَّن روابط النتائج فقط في قاعدة Turso.
- **توليد غير متزامن**: الأداة تعيد `task_id` فورًا (مع نافذة انتظار قصيرة تبث تقدمًا حيًا Progress notifications عربية كل ~3 ثوانٍ)، والعميل يتابع بـ `get_task` كل ~10 ثوانٍ.
- **دمج المقاطع** عبر خدمة خارجية (مشروع `video-merger`): دفع `urls` مباشرة أو `task_ids` لمهام فيديو مكتملة بالترتيب، بحد 10 مقاطع، والملف الناتج يُحذف من خدمة الدمج بعد ~24 ساعة (مذكور في وصف الأداة وتعليمات الخادم).

## الموديلات المدمجة

| canonical | النوع | kie.ai | CometAPI |
|---|---|---|---|
| `gpt-image-2-6/flare-text-to-image` | صورة | `gpt-image-2-6/flare-text-to-image` | `gpt-image-2.6-flare-text-to-image` |
| `grok-imagine-video-1-5-preview` | فيديو (صوت متزامن أصلي) | `grok-imagine-video-1-5-preview` | `grok-imagine-video-1-5-preview` |

تقبل الصيغ البديلة بالنقاط (مثل `gpt-image-2.6/...`) وتوحّدها، ويمكن تجاوز الأسماء بمتغيرات البيئة (`KIE_IMAGE_MODEL`، `KIE_VIDEO_MODEL`، `COMETAPI_IMAGE_MODEL`، `COMETAPI_VIDEO_MODEL`).

## التشغيل محليًا

```bash
cd media-generator
npm install
cp .env.example .env.local   # ثم املأ قيم Turso و MERGER_API_BASE
npm run dev                  # http://localhost:3000
```

الواجهة على `/`، فحص الحالة على `/api/health`، والخادم على `/mcp`.

## النشر على Vercel

1. أنشئ قاعدة Turso مجانية:
   ```bash
   turso db create <name>
   turso db show <name> --url        # TURSO_DATABASE_URL
   turso db tokens create <name>     # TURSO_AUTH_TOKEN
   ```
2. اربط المستودع بـ Vercel واضبط **Root Directory = `media-generator`**.
3. أضف المتغيرات في Settings → Environment Variables:

| المتغير | إلزامي | الوصف |
|---|---|---|
| `TURSO_DATABASE_URL` | ✅ | `libsql://<db>-<org>.turso.io` |
| `TURSO_AUTH_TOKEN` | ✅ | توكن Turso بصلاحيات كتابة |
| `MERGER_API_BASE` | ✅ للدمج | رابط نشر مشروع `video-merger` (مثل `https://your-merger.vercel.app`) |
| `MCP_ACCESS_TOKEN` | اختياري | إن ضُبط يُطلب `Authorization: Bearer` على `/mcp` |
| `KIE_API_BASE` / `COMETAPI_API_BASE` | اختياري | الافتراضي `https://api.kie.ai` و `https://api.cometapi.com` |
| `KIE_IMAGE_MODEL` … `COMETAPI_VIDEO_MODEL` | اختياري | تجاوز أسماء الموديلات |

4. Deploy — كل شيء يعمل: libSQL يتصل عبر HTTP ومناسب للـ serverless، و`/mcp` يدعم الـ streaming.

> **ملاحظة عن المدد على Vercel:** نافذة انتظار الأداة (حتى 240 ثانية) قد تتجاوز حد الدالة في خطط Hobby. حتى لو قُطع النداء الأول، المهمة مسجلة في قاعدة البيانات وتُستكمل عبر `get_task` — هذا سلوك مقصود بالتصميم.

## إضافة المفاتيح

من الواجهة (البطاقة الأولى): اختر المزود (kie.ai أو CometAPI) وألصق المفتاح مع تسمية اختيارية. أضف عدة مفاتيح — التجربة تسلسلية بترتيب الإضافة مع تبديل فوري تلقائي عند أي خطأ أو نفاد رصيد. المفاتيح لا تُعاد أبدًا كاملة في أي استجابة (مقنعة `ABCD123••••••••WXYZ`).

## توصيل العملاء

- **ChatGPT:** Settings → Connectors → Create → Custom MCP server → ضع `<origin>/mcp` في Server URL.
- **Claude Desktop:** في `claude_desktop_config.json`:
  ```json
  {"mcpServers":{"media-generator":{"type":"http","url":"https://<your-app>.vercel.app/mcp"}}}
  ```
- **Cursor / Windsurf / Cline:** نفس الصيغة في `mcp.json` (بدون `type`).
- إن ضُبط `MCP_ACCESS_TOKEN` أضف `"headers":{"Authorization":"Bearer <token>"}`.

## اختبار سريع بـ curl

```bash
curl -s -X POST http://localhost:3000/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl","version":"1.0"}}}'

# ثم أرسل notifications/initialized ثم tools/list (برأس mcp-session-id من التهيئة)
```

## خادم تجريبي بلا رصيد

لتجربة كل المسارات محليًا دون استهلاك رصيد (تبديل المفاتيح، الإشعارات، الفشل الوسطي):

```bash
node scripts/mock-kie-server.js   # يحاكي kie.ai على :3999
# ثم شغّل التطبيق مع: KIE_API_BASE=http://localhost:3999
# مفاتيح الاختبار: kie-bad-first (401) / kie-empty-402 (402) / kie-mid-fail (فشل وسطي) / أي قيمة أخرى صالحة
```

## ملاحظات معمارية

- النقل المستخدم هو `WebStandardStreamableHTTPServerTransport` من SDK الرسمي — وهو **نفس جوهر** `StreamableHTTPServerTransport` (الأخير غلاف Node حوله) وتوصي به SDK نفسها لبيئات Request/Response القياسية مثل Next.js App Router، دون أي JSON-RPC يدوي.
- **kie.ai يعيد HTTP 200 مع كود الخطأ في جسم الاستجابة** — عميل المزود يفحص حقل `code` دائمًا (تم التحقق من الأشكال من التوثيق الرسمي واختبارها فعليًا).
- أخطاء خدمة الدمج المعلنة (HTTP 4xx/5xx) = فشل حتمي فوري؛ أخطاء شبكتنا = مؤقتة وتستمر بالاستعلام حتى انتهاء النافذة.
- `.env*` في `.gitignore` — لا يُرفع أي سر إلى Git إطلاقًا.
