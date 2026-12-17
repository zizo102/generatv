# generatv — مولّد الوسائط MCP + خدمة دمج الفيديوهات

مستودع يحوي مشروعين مستقلين يكملان بعضهما:

| المشروع | المسار | الوصف |
|---|---|---|
| **media-generator** | [`media-generator/`](./media-generator/README.md) | خادم MCP (Next.js + TypeScript + Tailwind) لتوليد الصور والفيديو عبر kie.ai و CometAPI مع تبديل مفاتيح تسلسلي صامت ولوحة إدارة عربية RTL |
| **video-merger** | [`video-merger/`](./video-merger/README.md) | خدمة دمج الفيديوهات (Node.js خالص + ffmpeg + Turso) بواجهة عربية وAPI عامة — اربطها بـ media-generator عبر `MERGER_API_BASE` |

## البدء السريع

1. **قاعدة Turso واحدة تكفي للمشروعين** (جداول منفصلة تمامًا):

   ```bash
   turso db create generatv
   turso db show generatv --url       # libsql://generatv-<org>.turso.io
   turso db tokens create generatv
   ```

2. **شغّل خدمة الدمج** (منفذ 3001):

   ```bash
   cd video-merger && npm install
   cp .env.example .env    # TURSO_DATABASE_URL + TURSO_AUTH_TOKEN
   npm run dev
   ```

3. **شغّل خادم MCP** (منفذ 3000):

   ```bash
   cd media-generator && npm install
   cp .env.example .env.local   # قيم Turso + MERGER_API_BASE=http://localhost:3001
   npm run dev
   ```

4. افتح `http://localhost:3000` — أضف مفتاح kie.ai من البطاقة الأولى، ثم وصّل أي عميل MCP بالرابط `http://localhost:3000/mcp`.

## النشر على Vercel (مشروعان من المستودع نفسه)

انشر المستودع مرتين من GitHub واضبط في كل منهما **Root Directory**:

| النشر | Root Directory | المتغيرات الإلزامية |
|---|---|---|
| خدمة الدمج | `video-merger` | `TURSO_DATABASE_URL`، `TURSO_AUTH_TOKEN` |
| خادم MCP | `media-generator` | `TURSO_DATABASE_URL`، `TURSO_AUTH_TOKEN`، `MERGER_API_BASE` (رابط نشر خدمة الدمج) |

بعد نشر الخدمتين، عدّل `MERGER_API_BASE` في نشر media-generator إلى رابط video-merger (مثل `https://your-merger.vercel.app`).

## الأمان

- `.env` و `.env.local` وكل ملفات البيئة **مستثناة من Git** — لا يُرفع أي سر إلى المستودع.
- مفاتيح API تُدار من لوحة media-generator وتُخزَّن في Turso، ولا تُعاد كاملة في أي استجابة (تُقنَّع دائمًا).
- يمكن حماية `/mcp` برمز Bearer عبر `MCP_ACCESS_TOKEN`.

## الاختبارات المنفذة

- media-generator: `tsc --noEmit` نظيف + `next build` ناجح + **62 فحص e2e** (health، tools/list، تبديل تسلسلي كامل، صورة، فيديو بنافذة انتظار + get_task، دمج بروابط عامة وبـ task_ids مع تحقق الترتيب، رفض برسائل عربية، list_media، الواجهة).
- video-merger: **12 فحص وحدات** + **18 فحص HTTP** (Range 206، رفع أجزاء، حدود، حذف، JSON تالف).
