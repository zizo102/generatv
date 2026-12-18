/* خادم تطوير محلي يحاكي بيئة Vercel — يوزع المسارات الديناميكية إلى req.query ويقدم public/ */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

require("../lib/env"); // تحميل .env يدويًا

const PORT = parseInt(process.env.PORT || "3001", 10);

const handlers = {
  jobs: require("../api/jobs"),
  upload: require("../api/upload"),
  config: require("../api/config"),
  cron: require("../api/cron"),
  jobItem: require("../api/jobs/[id]"),
  jobProcess: require("../api/jobs/[id]/process"),
  jobVideo: require("../api/jobs/[id]/video"),
};

function cors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Range, Accept");
  res.setHeader("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges, Content-Length, Content-Disposition");
}

const server = http.createServer(async (req, res) => {
  cors(res);
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const p = url.pathname;

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    return res.end();
  }

  // الواجهة الثابتة
  if (req.method === "GET" && (p === "/" || p === "/index.html")) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return fs.createReadStream(path.join(__dirname, "..", "public", "index.html")).pipe(res);
  }

  try {
    // توجيه المسارات — الديناميكية تُحقن في req.query تمامًا كما تفعل Vercel
    let handler = null;
    if (p === "/api/jobs") handler = handlers.jobs;
    else if (p === "/api/upload") handler = handlers.upload;
    else if (p === "/api/config") handler = handlers.config;
    else if (p === "/api/cron") handler = handlers.cron;
    else {
      const m1 = p.match(/^\/api\/jobs\/([^/]+)$/);
      const m2 = p.match(/^\/api\/jobs\/([^/]+)\/process$/);
      const m3 = p.match(/^\/api\/jobs\/([^/]+)\/video$/);
      if (m2) {
        handler = handlers.jobProcess;
        req.query = { id: decodeURIComponent(m2[1]) };
      } else if (m3) {
        handler = handlers.jobVideo;
        req.query = { id: decodeURIComponent(m3[1]) };
      } else if (m1) {
        handler = handlers.jobItem;
        req.query = { id: decodeURIComponent(m1[1]) };
      }
    }
    if (p === "/api/upload" || p === "/api/jobs" || p === "/api/config" || p === "/api/cron") {
      req.query = Object.fromEntries(url.searchParams.entries());
    } else if (req.query && Object.keys(req.query).length && url.search) {
      // دمج بارامترات الاستعلام مع بارامترات المسار
      for (const [k, v] of url.searchParams) req.query[k] = v;
    }
    if (!handler) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      return res.end(JSON.stringify({ error: "المسار غير موجود" }));
    }
    await handler(req, res);
  } catch (e) {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
    }
    res.end(JSON.stringify({ error: e.message }));
  }
});

server.listen(PORT, () => {
  console.log(`[dev] خدمة الدمج تعمل على http://localhost:${PORT}`);
});
