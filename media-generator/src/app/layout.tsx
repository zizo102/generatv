import type { Metadata } from "next";
import "./globals.css";

// واجهة عربية RTL بالكامل (مواصفة 9) — خط Cairo مع بدائل نظامية
export const metadata: Metadata = {
  title: "مولّد الوسائط — خادم MCP",
  description: "خادم MCP لتوليد الصور والفيديو بالذكاء الاصطناعي ودمج المقاطع، مع إدارة مفاتيح ومتابعة مهام حية",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ar" dir="rtl">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="antialiased">{children}</body>
    </html>
  );
}
