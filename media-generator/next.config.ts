import type { NextConfig } from "next";

/* ============================================================================
 * لا ملفات محلية في الإنتاج — كل شيء عبر Turso HTTP وخدمة الدمج (متوافق مع Vercel)
 *
 * خيارات نشر إضافية (تُفعّل بمتغيرات البيئة وقت البناء):
 * - BUILD_STANDALONE=1      → output standalone (نشر على خادم Node واحد: node server.js)
 * - MERGER_PROXY_TARGET=.. → وكيل عكسي لخدمة الدمج الداخلية (مثال: http://127.0.0.1:3101)
 *   يُظهر واجهة الدمج على /merger.html بمساراتها النسبية /api/jobs و /api/config و /api/upload
 * - MOCK_PROXY_TARGET=..   → وكيل عكسي للمحاكي الداخلي (مثال: http://127.0.0.1:3999)
 *   لخدمة روابط نتائجه العامة /clips/* و /generated/*
 * ========================================================================== */

async function buildRewrites() {
  const merger = process.env.MERGER_PROXY_TARGET;
  const mock = process.env.MOCK_PROXY_TARGET;
  if (!merger && !mock) return [];
  return [
    ...(merger
      ? [
          { source: "/api/config", destination: `${merger}/api/config` },
          { source: "/api/jobs/:path*", destination: `${merger}/api/jobs/:path*` },
          { source: "/api/upload", destination: `${merger}/api/upload` },
        ]
      : []),
    ...(mock
      ? [
          { source: "/clips/:path*", destination: `${mock}/clips/:path*` },
          { source: "/generated/:path*", destination: `${mock}/generated/:path*` },
        ]
      : []),
  ];
}

const nextConfig: NextConfig = {
  ...(process.env.BUILD_STANDALONE === "1" ? { output: "standalone" as const } : {}),
  rewrites: buildRewrites,
};

export default nextConfig;
