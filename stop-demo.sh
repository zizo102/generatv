#!/bin/bash
# إيقاف خدمات التجربة المحلية
pkill -f "scripts/dev.js" 2>/dev/null && echo "✓ أُوقفت خدمة الدمج" || true
pkill -f "mock-kie-server.js" 2>/dev/null && echo "✓ أُوقف المحاكي" || true
pkill -f "next dev" 2>/dev/null && echo "✓ أُوقف التطبيق" || true
pkill -f "next-server" 2>/dev/null || true
echo "تم — لإعادة التشغيل: bash run-demo.sh"
