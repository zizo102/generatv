@echo off
rem إيقاف خدمات التجربة المحلية (ويندوز)
taskkill /F /FI "WINDOWTITLE eq video-merger*" >nul 2>nul
taskkill /F /FI "WINDOWTITLE eq mock-kie*" >nul 2>nul
taskkill /F /FI "WINDOWTITLE eq media-generator*" >nul 2>nul
taskkill /F /IM ffmpeg.exe >nul 2>nul
echo تم - لإعادة التشغيل: run-demo.bat
pause
