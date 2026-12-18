@echo off
rem ============================================================
rem  تجربة النظام كاملا محليا بأمر واحد (ويندوز)
rem  الاستخدام:  double-click أو  run-demo.bat
rem  المتطلبات: Node.js 18+ (لا يحتاج ffmpeg ولا مفاتيح خارجية)
rem  ملاحظة: يعمل من أي مسار حتى لو يحتوي مسافات أو حروفًا عربية
rem ============================================================
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js غير مثبت - ثبته من nodejs.org أولا & pause & exit /b 1)

if not exist media-generator\node_modules (
  echo == تثبيت اعتماديات التطبيق ==
  call npm --prefix media-generator install --no-audit --no-fund
)
if not exist video-merger\node_modules (
  echo == تثبيت اعتماديات خدمة الدمج ==
  call npm --prefix video-merger install --no-audit --no-fund
)

rem تأمين ثنائي ffmpeg — بعض إصدارات npm الجديدة تمنع سكربتات ما بعد التثبيت
if exist video-merger\node_modules\ffmpeg-static\install.js if not exist video-merger\node_modules\ffmpeg-static\ffmpeg (
  echo == تنزيل ثنائي ffmpeg ==
  cd /d "%~dp0video-merger\node_modules\ffmpeg-static"
  call node install.js
  cd /d "%~dp0"
)

rem cmd /k حتى تبقى النوافذ مفتوحة عند أي خطأ وتراه بنفسك
rem (النوافذ ترث المجلد الحالي — نستخدم cd نسبيا قصيرا آمنا مع المسافات)
start "video-merger" /min cmd /k "cd video-merger && set PORT=3001&& set TURSO_DATABASE_URL=file:local-merger.db&& node scripts/dev.js"
start "mock-kie" /min cmd /k "cd media-generator && set MOCK_PORT=3999&& set MOCK_ASSET_DIR=%~dp0media-generator\scripts\mock-assets&& node scripts/mock-kie-server.js"
start "media-generator" /min cmd /k "cd media-generator && set KIE_API_BASE=http://localhost:3999&& set MERGER_API_BASE=http://localhost:3001&& call npm run dev"

echo بانتظار إقلاع الخدمات (قد تستغرق أول مرة أكثر من دقيقة)...
timeout /t 20 /nobreak >nul
node seed-demo-key.js

echo.
echo ============================================================
echo   النظام يعمل الآن:
echo   لوحة التحكم:      http://localhost:3000
echo   واجهة الدمج:      http://localhost:3001
echo   خادم MCP:         http://localhost:3000/mcp
echo   للإيقاف: شغل stop-demo.bat
echo ============================================================
start http://localhost:3000
pause
