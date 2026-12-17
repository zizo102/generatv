/* أدوات ffmpeg — ffprobe للفحص + ترميز مع تقدم حقيقي + ensureExecutable */
const fs = require("node:fs");
const path = require("node:path");
const { spawn, execFile } = require("node:child_process");

const exeCache = new Map();

/** الثنائي قد يفقد صلاحية التنفيذ في الاستضافة → ننسخه إلى /tmp بصلاحية 755 عند الحاجة (مواصفة 14-4) */
async function ensureExecutable(binPath) {
  if (exeCache.has(binPath)) return exeCache.get(binPath);
  let usable = binPath;
  try {
    fs.accessSync(binPath, fs.constants.X_OK);
  } catch {
    const target = path.join("/tmp", path.basename(binPath));
    fs.copyFileSync(binPath, target);
    fs.chmodSync(target, 0o755);
    usable = target;
  }
  exeCache.set(binPath, usable);
  return usable;
}

/** فحص مصدر: الدقة ومعدل الإطارات والمدة ووجود الصوت (مواصفة 14-4) */
function probe(file) {
  return new Promise((resolve, reject) => {
    ensureExecutable(require("ffprobe-static").path).then((bin) => {
      execFile(
        bin,
        ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", file],
        { maxBuffer: 10 * 1024 * 1024 },
        (err, stdout) => {
          if (err) return reject(new Error(`فشل فحص المصدر بـ ffprobe: ${err.message}`));
          try {
            const info = JSON.parse(stdout);
            const video = (info.streams || []).find((s) => s.codec_type === "video");
            const audio = (info.streams || []).find((s) => s.codec_type === "audio");
            if (!video) return reject(new Error("لا يوجد مسار فيديو في المصدر"));
            const fps = (() => {
              const m = String(video.r_frame_rate || "0/1").match(/^(\d+)\/(\d+)$/);
              if (!m) return 30;
              const d = parseInt(m[2], 10);
              return d > 0 ? Math.round((parseInt(m[1], 10) / d) * 100) / 100 : 30;
            })();
            resolve({
              width: parseInt(video.width, 10) || 0,
              height: parseInt(video.height, 10) || 0,
              fps,
              duration: parseFloat(info.format?.duration || video.duration || 0),
              hasAudio: Boolean(audio),
            });
          } catch (e) {
            reject(new Error("تعذر تحليل مخرجات ffprobe"));
          }
        }
      );
    });
  });
}

/**
 * تشغيل ffmpeg بمعطيات وتحليل out_time_us من -progress pipe:1
 * onProgress(ratio 0..1) تُستدعى أثناء الترميز
 */
function runFfmpeg(args, { onProgress } = {}) {
  return new Promise((resolve, reject) => {
    ensureExecutable(require("ffmpeg-static")).then((bin) => {
      const proc = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
      let stderrTail = "";
      let lastUs = 0;
      proc.stdout.on("data", (chunk) => {
        const text = chunk.toString();
        const m = text.match(/out_time_us=(\d+)/);
        if (m) {
          lastUs = parseInt(m[1], 10);
          if (onProgress && lastUs >= 0) onProgress(lastUs);
        }
      });
      proc.stderr.on("data", (chunk) => {
        stderrTail = (stderrTail + chunk.toString()).slice(-2000);
      });
      proc.on("error", reject);
      proc.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`فشل ffmpeg (رمز ${code}): ${stderrTail.slice(-400)}`));
      });
    });
  });
}

module.exports = { ensureExecutable, probe, runFfmpeg };
