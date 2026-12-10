#!/usr/bin/env node
import { lstatSync, mkdirSync, readFileSync, writeFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const INSTALL = "npm install @resvg/resvg-js@2.6.2 @ffmpeg-installer/ffmpeg@1.1.0";
const STILL_THRESHOLD = 1.5;

const DEFAULT_BRAND = {
  name: "Brand",
  logoText: "Brand",
  colors: { ink: "#24170F", muted: "#7A6555", paper: "#F6EFE3", surface: "#EBDDC7", brand: "#2F5E4C", brandSoft: "#D6E5DA", accent: "#E8A33D", alert: "#B8402F", onBrand: "#FFFFFF" },
  fonts: { heading: "Fraunces", body: "Plus Jakarta Sans", hand: "Caveat" },
};

const clamp01 = (value) => Math.min(1, Math.max(0, value));
const esc = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const attrs = (map) => Object.entries(map).filter(([, value]) => value !== undefined && value !== null).map(([key, value]) => ` ${key}="${esc(value)}"`).join("");

export const h = {
  brand: DEFAULT_BRAND,
  W: 1080,
  H: 1920,
  safe: { x: 60, y: 250, w: 900, h: 1250, right: 960, bottom: 1500, cx: 510, cy: 875 },
  ease: {
    in: (t) => clamp01(t) ** 3,
    out: (t) => 1 - (1 - clamp01(t)) ** 3,
    inOut: (t) => (t < 0.5 ? 4 * clamp01(t) ** 3 : 1 - (-2 * clamp01(t) + 2) ** 3 / 2),
    back: (t) => {
      const u = clamp01(t) - 1;
      return 1 + 2.70158 * u ** 3 + 1.70158 * u ** 2;
    },
  },
  tween(t, t0, t1, from, to, easing = h.ease.out) {
    return from + (to - from) * easing(clamp01((t - t0) / (t1 - t0)));
  },
  stagger: (index, step) => index * step,
  font(name) {
    return this.brand.fonts[name] ?? name ?? this.brand.fonts.body;
  },
  text(str, o = {}) {
    return `<text${attrs({
      x: o.x ?? 0, y: o.y ?? 0, "font-size": o.size ?? 48, "font-family": `'${h.font(o.font ?? "body")}', sans-serif`,
      fill: o.color ?? h.brand.colors.ink, "text-anchor": o.anchor ?? "start", "font-weight": o.weight ?? 400,
      opacity: o.opacity, transform: o.transform, "letter-spacing": o.spacing,
    })}>${esc(str)}</text>`;
  },
  rect(o) {
    return `<rect${attrs({ x: o.x, y: o.y, width: o.w, height: o.h, rx: o.rx, fill: o.fill ?? "none", stroke: o.stroke, "stroke-width": o.sw, opacity: o.opacity, transform: o.transform })}/>`;
  },
  circle(o) {
    return `<circle${attrs({ cx: o.cx, cy: o.cy, r: Math.max(0, o.r), fill: o.fill ?? "none", stroke: o.stroke, "stroke-width": o.sw, opacity: o.opacity, transform: o.transform })}/>`;
  },
  path(o) {
    return `<path${attrs({ d: o.d, fill: o.fill ?? "none", stroke: o.stroke, "stroke-width": o.sw, "stroke-linecap": "round", "stroke-linejoin": "round", "stroke-dasharray": o.dash, "stroke-dashoffset": o.offset, opacity: o.opacity, transform: o.transform })}/>`;
  },
  group(transform, children) {
    return `<g${attrs({ transform })}>${Array.isArray(children) ? children.join("") : children}</g>`;
  },
};

const FONT_FAMILY = /^[A-Za-z0-9][A-Za-z0-9 ]{0,59}$/;
const FONT_WEIGHT = /^[1-9]00$/;
const FONT_CSS_MAX = 200 * 1024;
const FONT_FILE_MAX = 5 * 1024 * 1024;
const FONT_FILES_PER_FAMILY = 4;
const FONT_TIMEOUT_MS = 15_000;

export const fontFamilyAllowed = (family) => typeof family === "string" && FONT_FAMILY.test(family);

export const fontCacheName = (family, weight) => `${String(family).toLowerCase().replace(/[^a-z0-9]/g, "")}-${weight}.ttf`;

export function fontFileUrlAllowed(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "fonts.gstatic.com" && url.port === "" && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}

async function readLimited(res, max) {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) throw new Error("font download is too large");
  const chunks = [];
  let size = 0;
  if (res.body) {
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > max) throw new Error("font download is too large");
      chunks.push(chunk);
    }
  }
  return Buffer.concat(chunks);
}

async function fetchLimited(url, max, headers) {
  const res = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(FONT_TIMEOUT_MS) });
  return { ok: res.ok, data: res.ok ? await readLimited(res, max) : null };
}

const FONT_CACHE_DIR = ".fonts";

function fontCacheFolder(outDir) {
  mkdirSync(outDir, { recursive: true });
  const cacheDir = join(realpathSync(outDir), FONT_CACHE_DIR);
  mkdirSync(cacheDir, { recursive: true });
  const info = lstatSync(cacheDir);
  if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(cacheDir) !== cacheDir) throw new Error("font cache folder is not allowed");
  return cacheDir;
}

function fontCacheHit(file) {
  try {
    const info = lstatSync(file);
    return info.isFile() && !info.isSymbolicLink() && info.size > 0 && info.size <= FONT_FILE_MAX && realpathSync(file) === file;
  } catch {
    return false;
  }
}

export async function ensureFonts(brand, outDir) {
  const files = [];
  let cacheDir;
  try {
    cacheDir = fontCacheFolder(outDir);
  } catch (error) {
    console.log(`NOTICE fonts not downloaded (${error.message}). The film uses system fonts.`);
    return files;
  }
  const families = [...new Set([brand.fonts.heading, brand.fonts.body, brand.fonts.hand].filter(Boolean))];
  const cachePath = (family, weight) => {
    const file = join(cacheDir, fontCacheName(family, weight));
    if (!file.startsWith(cacheDir + sep)) throw new Error("font cache path is not allowed");
    return file;
  };
  for (const family of families) {
    try {
      if (!fontFamilyAllowed(family)) throw new Error("font family name is not allowed");
      const cached = [400, 700].map((weight) => cachePath(family, weight));
      if (cached.every(fontCacheHit)) {
        files.push(...cached);
        continue;
      }
      const name = encodeURIComponent(family).replace(/%20/g, "+");
      // Google Fonts serves TrueType files only to clients without a browser user agent.
      const headers = { "user-agent": "curl/8.0" };
      let css = await fetchLimited(`https://fonts.googleapis.com/css2?family=${name}:wght@400;700`, FONT_CSS_MAX, headers);
      if (!css.ok) css = await fetchLimited(`https://fonts.googleapis.com/css2?family=${name}`, FONT_CSS_MAX, headers);
      if (!css.ok) throw new Error(`font ${family} not found`);
      let taken = 0;
      for (const match of css.data.toString("utf8").matchAll(/font-weight:\s*(\d+);[\s\S]*?url\((https:[^)]+?)\)/g)) {
        if (taken >= FONT_FILES_PER_FAMILY) break;
        if (!FONT_WEIGHT.test(match[1]) || !fontFileUrlAllowed(match[2])) continue;
        taken++;
        const file = cachePath(family, match[1]);
        const font = await fetchLimited(match[2], FONT_FILE_MAX, undefined);
        if (!font.ok) throw new Error(`font ${family} file not found`);
        const temp = join(cacheDir, `.${randomBytes(8).toString("hex")}.tmp`);
        try {
          writeFileSync(temp, font.data, { flag: "wx" });
          renameSync(temp, file);
        } finally {
          rmSync(temp, { force: true });
        }
        files.push(file);
      }
    } catch (error) {
      console.log(`NOTICE fonts not downloaded (${error.message}). The film uses system fonts.`);
    }
  }
  return files;
}

function parseArgs(argv) {
  const args = { scenes: null, out: "out", audio: null, fps: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") args.out = argv[++i];
    else if (argv[i] === "--audio") args.audio = argv[++i];
    else if (argv[i] === "--fps") args.fps = Number(argv[++i]);
    else if (!args.scenes) args.scenes = argv[i];
  }
  return args;
}

async function main() {
  let Resvg;
  let ffmpegPath;
  try {
    ({ Resvg } = await import("@resvg/resvg-js"));
    ffmpegPath = (await import("@ffmpeg-installer/ffmpeg")).default.path;
  } catch {
    console.error(`Missing dependencies. Run this in the folder of film.mjs, then start again:\n${INSTALL}`);
    process.exit(2);
  }
  const args = parseArgs(process.argv.slice(2));
  if (!args.scenes) {
    console.error("Usage: node film.mjs <scenes.mjs> --out <dir> [--audio <file>] [--fps 30]");
    process.exit(1);
  }
  const spec = (await import(pathToFileURL(resolve(args.scenes)).href)).default;
  const width = spec.width ?? 1080;
  const height = spec.height ?? 1920;
  const fps = args.fps ?? spec.fps ?? 30;
  const duration = spec.duration ?? 15;
  const given = typeof spec.brand === "string"
    ? JSON.parse(readFileSync(resolve(dirname(resolve(args.scenes)), spec.brand), "utf8"))
    : spec.brand ?? {};
  const brand = {
    ...DEFAULT_BRAND, ...given,
    colors: { ...DEFAULT_BRAND.colors, ...given.colors },
    fonts: { ...DEFAULT_BRAND.fonts, ...given.fonts },
  };
  h.brand = brand;
  h.W = width;
  h.H = height;

  const out = resolve(args.out);
  mkdirSync(join(out, "preview"), { recursive: true });
  const fontFiles = await ensureFonts(brand, out);
  const fontOptions = { fontFiles, loadSystemFonts: fontFiles.length === 0, defaultFontFamily: brand.fonts.body };

  const frameSvg = (time) => {
    const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="${brand.colors.paper}"/>`];
    spec.scenes.forEach((scene, index) => {
      if (time < scene.start || time >= scene.end) return;
      try {
        const drawn = scene.draw(time - scene.start, h);
        parts.push(`<g>${Array.isArray(drawn) ? drawn.join("") : drawn}</g>`);
      } catch (error) {
        throw new Error(`scene ${index + 1} failed at ${time.toFixed(2)} s: ${error.message}`);
      }
    });
    parts.push("</svg>");
    return parts.join("");
  };
  const render = (time) => new Resvg(frameSvg(time), { fitTo: { mode: "width", value: width }, font: fontOptions }).render();

  const total = Math.round(duration * fps);
  const ffArgs = ["-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${width}x${height}`, "-r", String(fps), "-i", "-"];
  if (args.audio) ffArgs.push("-i", resolve(args.audio));
  ffArgs.push("-map", "0:v", "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart");
  if (args.audio) ffArgs.push("-map", "1:a", "-c:a", "aac", "-b:a", "192k", "-af", `afade=t=out:st=${Math.max(0, duration - 0.5)}:d=0.5,apad`, "-t", String(duration));
  ffArgs.push(join(out, "film.mp4"));
  const ffmpeg = spawn(ffmpegPath, ffArgs, { stdio: ["pipe", "inherit", "inherit"] });
  const done = once(ffmpeg, "close");
  ffmpeg.stdin.on("error", () => {});
  ffmpeg.once("close", (code) => code && process.exit(1));

  const step = 12;
  const samples = [];
  for (let i = 0; i < total; i++) {
    const image = render(i / fps);
    const pixels = image.pixels;
    const sample = new Uint8Array(Math.ceil(height / step) * Math.ceil(width / step) * 3);
    let k = 0;
    for (let y = 0; y < height; y += step) for (let x = 0; x < width; x += step) {
      const p = (y * width + x) * 4;
      sample[k++] = pixels[p]; sample[k++] = pixels[p + 1]; sample[k++] = pixels[p + 2];
    }
    samples.push(sample);
    await new Promise((resolveWrite) => ffmpeg.stdin.write(pixels, resolveWrite));
    if ((i + 1) % 100 === 0) console.log(`Rendered ${i + 1}/${total} frames`);
  }
  ffmpeg.stdin.end();
  const [code] = await done;
  if (code !== 0) throw new Error(`ffmpeg exited with code ${code}`);

  const shots = [0.1, 0.4, 0.7, 0.97].map((fraction, index) => {
    const png = render(Math.min(duration - 1 / fps, duration * fraction)).asPng();
    writeFileSync(join(out, "preview", `frame-${index + 1}.png`), png);
    return png;
  });
  const tw = 270;
  const th = Math.round((tw * height) / width);
  const gap = 20;
  const sheetW = gap + shots.length * (tw + gap);
  const cells = shots.map((png, i) => `<image x="${gap + i * (tw + gap)}" y="${gap}" width="${tw}" height="${th}" href="data:image/png;base64,${png.toString("base64")}"/>`).join("");
  const sheet = `<svg xmlns="http://www.w3.org/2000/svg" width="${sheetW}" height="${th + gap * 2}"><rect width="100%" height="100%" fill="#1b1b1b"/>${cells}</svg>`;
  writeFileSync(join(out, "preview", "contact.png"), new Resvg(sheet, { fitTo: { mode: "width", value: sheetW } }).render().asPng());

  console.log(`Motion check: a frame is compared with the frame 0.5 s later. A mean difference below ${STILL_THRESHOLD}% of full brightness counts as still.`);
  let still = 0;
  const half = Math.round(fps / 2);
  for (let second = 0; second < Math.floor(duration); second++) {
    const a = samples[second * fps];
    const b = samples[Math.min(total - 1, second * fps + half)];
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
    const percent = (sum / a.length / 255) * 100;
    if (percent < STILL_THRESHOLD) {
      console.log(`STILL WARNING second ${second + 1}: change ${percent.toFixed(2)}%`);
      still++;
    }
  }
  console.log(`Wrote ${join(out, "film.mp4")} (${width}x${height}, ${fps} fps, ${duration} s)`);
  console.log(`STILL WARNINGS: ${still}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
