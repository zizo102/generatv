#!/bin/bash
# ============================================================================
# تجربة النظام كاملًا محليًا بأمر واحد — لوحة التحكم + خادم MCP + محاكي kie.ai + خدمة الدمج
# الاستخدام:  bash run-demo.sh   ثم افتح http://localhost:3000
# المتطلبات: Node.js 18+ (لا يحتاج ffmpeg ولا مفاتيح خارجية — كل شيء محلي)
# ============================================================================
set -euo pipefail
cd "$(dirname "$0")"

APP=http://localhost:3000
MERGER=http://localhost:3001
MOCK=http://localhost:3999

# 1) فحص المتطلبات
command -v node > /dev/null || { echo "❌ Node.js غير مثبت — ثبّته من nodejs.org أولًا"; exit 1; }
command -v npm > /dev/null || { echo "❌ npm غير متوفر"; exit 1; }

# 2) تثبيت الاعتماديات إن لم تكن موجودة
if [ ! -d media-generator/node_modules ]; then echo "== تثبيت اعتماديات التطبيق =="; npm --prefix media-generator install --no-audit --no-fund; fi
if [ ! -d video-merger/node_modules ]; then echo "== تثبيت اعتماديات خدمة الدمج =="; npm --prefix video-merger install --no-audit --no-fund; fi
# تأمين ثنائي ffmpeg — بعض إصدارات npm الجديدة تمنع سكربتات ما بعد التثبيت
if [ -f video-merger/node_modules/ffmpeg-static/install.js ] && [ ! -f video-merger/node_modules/ffmpeg-static/ffmpeg ]; then
  echo "== تنزيل ثنائي ffmpeg =="
  (cd video-merger/node_modules/ffmpeg-static && node install.js) || echo "⚠️ تعذر تنزيل ffmpeg — أعد المحاولة عند توفر الشبكة"
fi

# 3) خدمة الدمج على :3001 (قاعدة محلية + ffmpeg-static الذي يُثبت تلقائيًا)
(cd video-merger && exec nohup env PORT=3001 TURSO_DATABASE_URL=file:local-merger.db node scripts/dev.js > /tmp/merger.log 2>&1) &

# 4) محاكي kie.ai على :3999 (أصول جاهزة — لا يحتاج ffmpeg)
(cd media-generator && exec nohup env MOCK_PORT=3999 MOCK_ASSET_DIR="$PWD/scripts/mock-assets" node scripts/mock-kie-server.js > /tmp/mock.log 2>&1) &

# 5) التطبيق على :3000 (قاعدة تطوير محلية تلقائيًا — لا يحتاج Turso)
(cd media-generator && exec nohup env KIE_API_BASE=$MOCK MERGER_API_BASE=$MERGER npm run dev > /tmp/app.log 2>&1) &

echo "⏳ بانتظار إقلاع الخدمات..."
node -e '(async()=>{const fs=await import("node:fs");for(let i=0;i<120;i++){try{const r=await fetch("http://localhost:3000/api/health");if(r.ok){console.log("✓ التطبيق جاهز");return}}catch{}await new Promise(r=>setTimeout(r,1000))}console.error("لم يجهز التطبيق — آخر أسطر من /tmp/app.log:\n"+fs.readFileSync("/tmp/app.log","utf8").split("\n").slice(-15).join("\n"));process.exit(1)})()' || exit 1
node -e '(async()=>{for(let i=0;i<30;i++){try{await fetch("http://localhost:3001/api/config");console.log("✓ خدمة الدمج جاهزة");return}catch{}await new Promise(r=>setTimeout(r,1000))}})()'

# 6) مفتاح المحاكي التجريبي (آمن للتكرار)
node seed-demo-key.js || true

cat <<'BANNER'

============================================================
  ✅ النظام يعمل الآن — كل الواجهات جاهزة للتجربة:

  📊 لوحة التحكم:      http://localhost:3000
  🔗 واجهة الدمج:      http://localhost:3001
  🤖 خادم MCP:         http://localhost:3000/mcp

  مفاتيح المحاكي للتجربة (من لوحة التحكم → إضافة مفتاح):
    kie-demo-trial     نجاح كامل (موجود مسبقًا)
    kie-empty-402      خطأ رصيد 402 → تجربة التبديل الصامت
    kie-mid-fail       فشل منتصف المعالجة بعد ~2.5 ثانية

  ملاحظة: التوليد عبر المحاكي (مفتاح kie الحقيقي بلا رصيد) —
  الدمج حقيقي 100% عبر ffmpeg.
  للإيقاف: bash stop-demo.sh
============================================================
BANNER
