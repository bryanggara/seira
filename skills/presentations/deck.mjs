#!/usr/bin/env node
import { lstatSync, mkdirSync, readFileSync, writeFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const INSTALL = "npm install pptxgenjs@4.0.1 @resvg/resvg-js@2.6.2";
let PptxGenJS;
let Resvg;

const W = 13.333;
const M = 0.9;
const CW = W - 2 * M;
const PX = 1920 / W;
const SZ = { xl: 96, l: 48, m: 32, s: 18, xs: 12 };
const CHAR_W = 0.52;
const BOLD_W = 1.06;

const DEFAULT_BRAND = {
  name: "Brand",
  logoText: "Brand",
  colors: { ink: "#24170F", muted: "#7A6555", paper: "#F6EFE3", surface: "#EBDDC7", brand: "#2F5E4C", brandSoft: "#D6E5DA", accent: "#E8A33D", alert: "#B8402F", onBrand: "#FFFFFF" },
  fonts: { heading: "Fraunces", body: "Plus Jakarta Sans", hand: "Caveat" },
};

function parseArgs(argv) {
  const args = { spec: null, out: "out" };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") args.out = argv[++i];
    else if (!args.spec) args.spec = argv[i];
  }
  return args;
}

function loadBrand(spec, specDir) {
  let brand = spec.brand;
  if (typeof brand === "string") brand = JSON.parse(readFileSync(resolve(specDir, brand), "utf8"));
  brand = brand ?? {};
  return {
    ...DEFAULT_BRAND,
    ...brand,
    colors: { ...DEFAULT_BRAND.colors, ...brand.colors },
    fonts: { ...DEFAULT_BRAND.fonts, ...brand.fonts },
  };
}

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
    console.log(`NOTICE fonts not downloaded (${error.message}). The preview uses system fonts.`);
    return files;
  }
  const families = [...new Set([brand.fonts.heading, brand.fonts.body].filter(Boolean))];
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
      console.log(`NOTICE fonts not downloaded (${error.message}). The preview uses system fonts.`);
    }
  }
  return files;
}

const esc = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function wrapLines(text, size, widthIn, bold) {
  const maxChars = (widthIn * 72) / (size * CHAR_W * (bold ? BOLD_W : 1));
  const lines = [];
  for (const paragraph of String(text ?? "").split("\n")) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (next.length > maxChars && line) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    lines.push(line);
  }
  return lines;
}

const maxLinesOf = (box) => Math.max(1, Math.floor((box.h * 72) / (box.size * box.lineH) + 0.001));

function textBox(field, x, y, w, h, text, o) {
  return {
    kind: "text", field, x, y, w, h, text: String(text ?? ""),
    size: o.size, color: o.color, bold: !!o.bold, align: o.align ?? "left", valign: o.valign ?? "top",
    font: o.font ?? "body", lineH: o.lineH ?? 1.3, upper: !!o.upper,
  };
}
const rect = (x, y, w, h, fill, o = {}) => ({ kind: "rect", x, y, w, h, fill, radius: o.radius ?? 0, alpha: o.alpha ?? 1 });
const ellipse = (x, y, w, h, fill, alpha = 1) => ({ kind: "ellipse", x, y, w, h, fill, alpha });

function count(slide, key, min, max) {
  const list = slide[key];
  if (!Array.isArray(list) || list.length < min || list.length > max) throw new Error(`layout "${slide.layout}" needs ${min} to ${max} items in "${key}"`);
  return list;
}

function header(slide, c) {
  return [
    textBox("kicker", M, 0.78, CW, 0.3, slide.kicker ?? "", { size: SZ.xs, color: c.brand, bold: true, upper: true, lineH: 1.2 }),
    textBox("title", M, 1.1, CW, 1.1, slide.title, { size: SZ.m, color: c.ink, bold: true, font: "heading", lineH: 1.15 }),
  ];
}

const LAYOUTS = {
  cover(slide, c) {
    return {
      bg: c.brand, dark: true,
      boxes: [
        ellipse(9.0, -2.0, 6.8, 6.8, c.accent),
        ellipse(10.7, 3.0, 4.8, 4.8, c.brandSoft, 0.16),
        textBox("title", M, 2.25, 8.2, 2.4, slide.title, { size: SZ.l, color: c.onBrand, bold: true, font: "heading", lineH: 1.1 }),
        textBox("subtitle", M, 4.75, 7.6, 1.15, slide.subtitle ?? "", { size: SZ.m, color: c.brandSoft, lineH: 1.25 }),
        textBox("note", M, 6.0, 7.6, 0.4, slide.note ?? "", { size: SZ.xs, color: c.brandSoft, lineH: 1.3 }),
      ],
    };
  },

  statement(slide, c) {
    return {
      bg: c.paper,
      boxes: [
        textBox("kicker", M + 0.45, 1.5, 9, 0.3, slide.kicker ?? "", { size: SZ.xs, color: c.brand, bold: true, upper: true, lineH: 1.2 }),
        rect(M, 1.5, 0.12, 3.35, c.brand),
        textBox("title", M + 0.45, 2.0, 10.4, 2.8, slide.title, { size: SZ.l, color: c.ink, bold: true, font: "heading", lineH: 1.12 }),
        textBox("body", M + 0.45, 5.0, 7.6, 1.3, slide.body ?? "", { size: SZ.s, color: c.muted }),
      ],
    };
  },

  number(slide, c) {
    const value = String(slide.value ?? "");
    return {
      bg: c.paper,
      boxes: [
        ...header(slide, c),
        rect(M, 2.55, 6.3, 3.85, c.brand, { radius: 0.2 }),
        textBox("value", M + 0.5, 2.85, 5.3, 1.7, value, { size: value.length <= 7 ? SZ.xl : SZ.l, color: c.accent, bold: true, font: "heading", lineH: 1.05, valign: "middle" }),
        textBox("label", M + 0.5, 4.75, 5.3, 1.3, slide.label ?? "", { size: SZ.m, color: c.onBrand, lineH: 1.2 }),
        rect(7.75, 2.85, 0.08, 1.9, c.accent),
        textBox("note", 8.05, 2.85, 4.4, 3.2, slide.note ?? "", { size: SZ.s, color: c.ink }),
      ],
    };
  },

  steps(slide, c) {
    const steps = count(slide, "steps", 2, 4);
    const gap = 0.3;
    const cardW = (CW - gap * (steps.length - 1)) / steps.length;
    const boxes = [...header(slide, c)];
    steps.forEach((step, i) => {
      const x = M + i * (cardW + gap);
      boxes.push(
        rect(x, 2.55, cardW, 3.95, c.surface, { radius: 0.18 }),
        textBox(`steps[${i}].number`, x + 0.3, 2.8, cardW - 0.6, 0.85, String(i + 1).padStart(2, "0"), { size: SZ.l, color: c.brand, bold: true, font: "heading", lineH: 1.1 }),
        rect(x + 0.3, 3.75, 0.55, 0.06, c.accent),
        textBox(`steps[${i}].title`, x + 0.3, 4.0, cardW - 0.6, 0.7, step.title, { size: SZ.s, color: c.ink, bold: true, lineH: 1.25 }),
        textBox(`steps[${i}].text`, x + 0.3, 4.75, cardW - 0.6, 1.55, step.text, { size: SZ.s, color: c.muted, lineH: 1.3 }),
      );
    });
    return { bg: c.paper, boxes };
  },

  chart(slide, c) {
    return {
      bg: c.paper,
      boxes: [
        ...header(slide, c),
        { kind: "chart", x: M, y: 2.4, w: 7.7, h: 4.15, chart: slide.chart, colors: c },
        rect(9.05, 2.55, 3.38, 3.85, c.surface, { radius: 0.18 }),
        rect(9.35, 2.9, 0.55, 0.06, c.accent),
        textBox("note", 9.35, 3.2, 2.8, 3.0, slide.note ?? "", { size: SZ.s, color: c.ink, lineH: 1.35 }),
      ],
    };
  },

  timeline(slide, c) {
    const phases = count(slide, "phases", 2, 4);
    const colW = CW / phases.length;
    const boxes = [...header(slide, c), rect(M, 3.74, CW, 0.04, c.muted, { alpha: 0.45 })];
    phases.forEach((phase, i) => {
      const x = M + i * colW;
      boxes.push(
        textBox(`phases[${i}].when`, x, 2.65, colW - 0.3, 0.7, phase.when, { size: SZ.m, color: c.brand, bold: true, font: "heading", lineH: 1.15, valign: "bottom" }),
        ellipse(x, 3.58, 0.36, 0.36, i === phases.length - 1 ? c.accent : c.brand),
        textBox(`phases[${i}].title`, x, 4.25, colW - 0.3, 0.7, phase.title, { size: SZ.s, color: c.ink, bold: true, lineH: 1.25 }),
        textBox(`phases[${i}].text`, x, 5.0, colW - 0.3, 1.5, phase.text, { size: SZ.s, color: c.muted, lineH: 1.3 }),
      );
    });
    return { bg: c.paper, boxes };
  },

  compare(slide, c) {
    const gap = 0.4;
    const colW = (CW - gap) / 2;
    const boxes = [...header(slide, c)];
    [["left", c.surface, c.ink, c.brand, c.brand], ["right", c.brand, c.onBrand, c.accent, c.accent]].forEach(([side, fill, ink, dot, head], k) => {
      const x = M + k * (colW + gap);
      const data = slide[side] ?? {};
      const points = Array.isArray(data.points) ? data.points : [];
      boxes.push(
        rect(x, 2.5, colW, 4.0, fill, { radius: 0.2 }),
        textBox(`${side}.title`, x + 0.4, 2.7, colW - 0.8, 0.7, data.title ?? "", { size: SZ.m, color: k ? c.onBrand : head, bold: true, font: "heading", lineH: 1.15 }),
      );
      points.forEach((point, i) => {
        const y = 3.55 + i * 0.7;
        boxes.push(
          ellipse(x + 0.4, y + 0.09, 0.15, 0.15, dot),
          textBox(`${side}.points[${i}]`, x + 0.75, y, colW - 1.15, 0.65, point, { size: SZ.s, color: ink, lineH: 1.25 }),
        );
      });
      if (points.length > 4) boxes.push({ kind: "warn", field: `${side}.points`, lines: points.length, max: 4 });
    });
    return { bg: c.paper, boxes };
  },

  closing(slide, c) {
    const contact = String(slide.contact ?? "");
    const pillW = Math.min(CW, (contact.length * SZ.s * CHAR_W * BOLD_W) / 72 + 0.7);
    return {
      bg: c.brand, dark: true,
      boxes: [
        ellipse(10.5, -1.7, 5.6, 5.6, c.accent),
        ellipse(9.4, 4.4, 5.2, 5.2, c.brandSoft, 0.12),
        textBox("title", M, 1.6, 9.2, 2.4, slide.title, { size: SZ.l, color: c.onBrand, bold: true, font: "heading", lineH: 1.1 }),
        textBox("body", M, 4.2, 7.6, 1.2, slide.body ?? "", { size: SZ.s, color: c.brandSoft, lineH: 1.35 }),
        ...(contact ? [rect(M, 5.65, pillW, 0.6, c.accent, { radius: 0.3 }), textBox("contact", M + 0.35, 5.65, pillW - 0.7, 0.6, contact, { size: SZ.s, color: c.ink, bold: true, align: "center", valign: "middle", lineH: 1.2 })] : []),
      ],
    };
  },
};

function footer(brand, c, dark, page) {
  const color = dark ? c.brandSoft : c.muted;
  return [
    rect(M, 6.78, CW, 0.012, dark ? c.brandSoft : c.surface, { alpha: dark ? 0.35 : 1 }),
    textBox("footer.logo", M, 6.9, 6, 0.3, brand.logoText, { size: SZ.xs, color, bold: true, lineH: 1.2 }),
    textBox("footer.page", W - M - 1.5, 6.9, 1.5, 0.3, String(page), { size: SZ.xs, color, align: "right", lineH: 1.2 }),
  ];
}

function niceMax(value) {
  if (value <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (step * pow >= value) return step * pow;
  return 10 * pow;
}

function seriesColors(c) {
  return [c.brand, c.accent, c.muted, c.brandSoft];
}

function chartSvg(box, brand) {
  const { chart, x, y, w, h } = box;
  const c = brand.colors;
  const font = `'${brand.fonts.body}', sans-serif`;
  const series = chart.series ?? [];
  const labels = chart.labels ?? [];
  const colors = seriesColors(c);
  const max = niceMax(Math.max(1, ...series.flatMap((s) => s.values)));
  const legendH = series.length > 1 ? 0.4 : 0;
  const px = (v) => v * PX;
  const left = x + 0.7;
  const top = y + 0.35 + legendH;
  const bottom = y + h - 0.5;
  const right = x + w - 0.1;
  const plotH = bottom - top;
  const out = [];
  for (let i = 0; i <= 4; i++) {
    const gy = bottom - (plotH * i) / 4;
    out.push(`<line x1="${px(left)}" x2="${px(right)}" y1="${px(gy)}" y2="${px(gy)}" stroke="${c.surface}" stroke-width="2"/>`);
    out.push(`<text x="${px(left - 0.12)}" y="${px(gy) + 8}" font-family="${esc(font)}" font-size="24" fill="${c.muted}" text-anchor="end">${esc(+(max * i / 4).toPrecision(3))}</text>`);
  }
  const slot = (right - left) / Math.max(1, labels.length);
  labels.forEach((label, i) => {
    out.push(`<text x="${px(left + slot * (i + 0.5))}" y="${px(bottom + 0.35)}" font-family="${esc(font)}" font-size="24" fill="${c.muted}" text-anchor="middle">${esc(label)}</text>`);
  });
  if (chart.type === "line") {
    series.forEach((s, k) => {
      const pts = s.values.map((v, i) => [left + slot * (i + 0.5), bottom - (plotH * v) / max]);
      out.push(`<polyline fill="none" stroke="${colors[k % 4]}" stroke-width="7" stroke-linejoin="round" stroke-linecap="round" points="${pts.map(([a, b]) => `${px(a)},${px(b)}`).join(" ")}"/>`);
      pts.forEach(([a, b], i) => {
        out.push(`<circle cx="${px(a)}" cy="${px(b)}" r="13" fill="${colors[k % 4]}" stroke="${c.paper}" stroke-width="4"/>`);
        out.push(`<text x="${px(a)}" y="${px(b) - 26}" font-family="${esc(font)}" font-size="24" font-weight="700" fill="${c.ink}" text-anchor="middle">${esc(s.values[i])}</text>`);
      });
    });
  } else {
    const groupW = slot * 0.62;
    const barW = groupW / Math.max(1, series.length);
    series.forEach((s, k) => {
      s.values.forEach((v, i) => {
        const bx = left + slot * (i + 0.5) - groupW / 2 + k * barW;
        const bh = (plotH * v) / max;
        out.push(`<rect x="${px(bx)}" y="${px(bottom - bh)}" width="${px(barW - 0.04)}" height="${px(bh)}" rx="8" fill="${colors[k % 4]}"/>`);
        out.push(`<text x="${px(bx + (barW - 0.04) / 2)}" y="${px(bottom - bh) - 14}" font-family="${esc(font)}" font-size="24" font-weight="700" fill="${c.ink}" text-anchor="middle">${esc(v)}</text>`);
      });
    });
  }
  if (series.length > 1) {
    series.forEach((s, k) => {
      const lx = left + k * 2.4;
      out.push(`<rect x="${px(lx)}" y="${px(y + 0.05)}" width="24" height="24" rx="6" fill="${colors[k % 4]}"/>`);
      out.push(`<text x="${px(lx) + 36}" y="${px(y + 0.05) + 20}" font-family="${esc(font)}" font-size="24" fill="${c.ink}">${esc(s.name)}</text>`);
    });
  }
  return out.join("");
}

function slideSvg(layout, brand) {
  const fonts = { heading: `'${brand.fonts.heading}', serif`, body: `'${brand.fonts.body}', sans-serif` };
  const px = (v) => v * PX;
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080"><rect width="1920" height="1080" fill="${layout.bg}"/>`];
  for (const box of layout.boxes) {
    if (box.kind === "rect") {
      out.push(`<rect x="${px(box.x)}" y="${px(box.y)}" width="${px(box.w)}" height="${px(box.h)}" rx="${px(box.radius)}" fill="${box.fill}" fill-opacity="${box.alpha}"/>`);
    } else if (box.kind === "ellipse") {
      out.push(`<ellipse cx="${px(box.x + box.w / 2)}" cy="${px(box.y + box.h / 2)}" rx="${px(box.w / 2)}" ry="${px(box.h / 2)}" fill="${box.fill}" fill-opacity="${box.alpha}"/>`);
    } else if (box.kind === "chart") {
      out.push(chartSvg(box, brand));
    } else if (box.kind === "text") {
      const text = box.upper ? box.text.toUpperCase() : box.text;
      const lines = wrapLines(text, box.size, box.w, box.bold);
      const sizePx = box.size * 2;
      const pitch = box.size * box.lineH * 2;
      const blockH = lines.length * pitch;
      const startY = box.valign === "middle" ? px(box.y + box.h / 2) - blockH / 2 : box.valign === "bottom" ? px(box.y + box.h) - blockH : px(box.y);
      const anchor = box.align === "right" ? "end" : box.align === "center" ? "middle" : "start";
      const ax = box.align === "right" ? px(box.x + box.w) : box.align === "center" ? px(box.x + box.w / 2) : px(box.x);
      lines.forEach((line, i) => {
        const baseline = startY + i * pitch + (pitch - sizePx) / 2 + sizePx * 0.82;
        out.push(`<text x="${ax}" y="${baseline.toFixed(1)}" font-family="${esc(fonts[box.font])}" font-size="${sizePx}" font-weight="${box.bold ? 700 : 400}" fill="${box.color}" text-anchor="${anchor}">${esc(line)}</text>`);
      });
    }
  }
  out.push("</svg>");
  return out.join("");
}

function fitWarnings(layout, page) {
  const warnings = [];
  for (const box of layout.boxes) {
    if (box.kind === "warn") warnings.push(`FIT WARNING slide ${page} ${box.field}: ${box.lines}/${box.max}`);
    if (box.kind !== "text" || !box.text) continue;
    const text = box.upper ? box.text.toUpperCase() : box.text;
    const lines = wrapLines(text, box.size, box.w, box.bold).length;
    const max = maxLinesOf(box);
    if (lines > max) warnings.push(`FIT WARNING slide ${page} ${box.field}: ${lines}/${max}`);
  }
  return warnings;
}

function addToPptx(pres, slide, layout, brand, spec) {
  const c = brand.colors;
  const hex = (value) => value.replace("#", "");
  slide.background = { color: hex(layout.bg) };
  const fonts = { heading: brand.fonts.heading, body: brand.fonts.body };
  for (const box of layout.boxes) {
    const geometry = { x: box.x, y: box.y, w: box.w, h: box.h };
    if (box.kind === "rect") {
      slide.addShape(box.radius ? pres.ShapeType.roundRect : pres.ShapeType.rect, {
        ...geometry, fill: { color: hex(box.fill), transparency: Math.round((1 - box.alpha) * 100) }, line: { type: "none" }, ...(box.radius ? { rectRadius: box.radius } : {}),
      });
    } else if (box.kind === "ellipse") {
      slide.addShape(pres.ShapeType.ellipse, { ...geometry, fill: { color: hex(box.fill), transparency: Math.round((1 - box.alpha) * 100) }, line: { type: "none" } });
    } else if (box.kind === "text") {
      if (!box.text) continue;
      slide.addText(box.upper ? box.text.toUpperCase() : box.text, {
        ...geometry, fontFace: fonts[box.font], fontSize: box.size, color: hex(box.color), bold: box.bold, align: box.align,
        valign: box.valign, margin: 0, wrap: true, fit: "none", lineSpacingMultiple: Math.max(0.8, box.lineH / 1.2),
      });
    } else if (box.kind === "chart") {
      const { chart } = box;
      const data = chart.series.map((s) => ({ name: s.name, labels: chart.labels, values: s.values }));
      const colors = seriesColors(c).map(hex);
      const common = {
        ...geometry, chartColors: colors.slice(0, Math.max(1, data.length)), showTitle: false, showLegend: data.length > 1, legendPos: "t",
        legendFontFace: fonts.body, legendFontSize: 12, legendColor: hex(c.ink),
        catAxisLabelFontFace: fonts.body, catAxisLabelFontSize: 12, catAxisLabelColor: hex(c.muted),
        valAxisLabelFontFace: fonts.body, valAxisLabelFontSize: 12, valAxisLabelColor: hex(c.muted),
        valGridLine: { color: hex(c.surface), size: 1 }, catGridLine: { style: "none" },
        showValue: true, dataLabelFontFace: fonts.body, dataLabelFontSize: 12, dataLabelColor: hex(c.ink), dataLabelFontBold: true,
      };
      if (chart.type === "line") slide.addChart(pres.charts.LINE, data, { ...common, lineSize: 3, lineDataSymbolSize: 9, dataLabelPosition: "t" });
      else slide.addChart(pres.charts.BAR, data, { ...common, barDir: "col", barGapWidthPct: 60, dataLabelPosition: "outEnd" });
    }
  }
  if (spec.notes) slide.addNotes(String(spec.notes));
}

async function main() {
  try {
    PptxGenJS = (await import("pptxgenjs")).default;
    ({ Resvg } = await import("@resvg/resvg-js"));
  } catch {
    console.error(`Missing dependencies. Run this in the folder of deck.mjs, then start again:\n${INSTALL}`);
    process.exit(2);
  }
  const args = parseArgs(process.argv.slice(2));
  if (!args.spec) {
    console.error("Usage: node deck.mjs <spec.json> --out <dir>");
    process.exit(1);
  }
  const specPath = resolve(args.spec);
  const spec = JSON.parse(readFileSync(specPath, "utf8"));
  const brand = loadBrand(spec, dirname(specPath));
  const out = resolve(args.out);
  mkdirSync(join(out, "preview"), { recursive: true });
  const fontFiles = await ensureFonts(brand, out);

  const pres = new PptxGenJS();
  pres.layout = "LAYOUT_WIDE";
  pres.title = spec.title ?? brand.name;
  pres.author = brand.name;

  const resvgOptions = { fitTo: { mode: "width", value: 1920 }, font: { fontFiles, loadSystemFonts: true, defaultFontFamily: brand.fonts.body } };
  const pngs = [];
  let warnings = 0;
  const slides = spec.slides ?? [];
  slides.forEach((entry, index) => {
    const page = index + 1;
    const build = LAYOUTS[entry.layout];
    if (!build) throw new Error(`slide ${page}: unknown layout "${entry.layout}"`);
    const layout = build(entry, brand.colors);
    layout.boxes.push(...footer(brand, brand.colors, !!layout.dark, page));
    for (const line of fitWarnings(layout, page)) {
      console.log(line);
      warnings++;
    }
    addToPptx(pres, pres.addSlide(), layout, brand, entry);
    const png = new Resvg(slideSvg(layout, brand), resvgOptions).render().asPng();
    pngs.push(png);
    writeFileSync(join(out, "preview", `slide-${String(page).padStart(2, "0")}.png`), png);
  });

  const cols = 4;
  const thumbW = 450;
  const thumbH = 253;
  const gap = 20;
  const pad = 30;
  const rows = Math.ceil(pngs.length / cols);
  const totalH = pad * 2 + rows * thumbH + (rows - 1) * gap;
  const cells = pngs.map((png, i) => {
    const cx = pad + (i % cols) * (thumbW + gap);
    const cy = pad + Math.floor(i / cols) * (thumbH + gap);
    return `<image x="${cx}" y="${cy}" width="${thumbW}" height="${thumbH}" href="data:image/png;base64,${png.toString("base64")}"/>`;
  });
  const overview = `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="${totalH}"><rect width="1920" height="${totalH}" fill="#1b1b1b"/>${cells.join("")}</svg>`;
  writeFileSync(join(out, "preview", "overview.png"), new Resvg(overview, { fitTo: { mode: "width", value: 1920 } }).render().asPng());

  await pres.writeFile({ fileName: join(out, "deck.pptx") });
  console.log(`Wrote ${join(out, "deck.pptx")} (${slides.length} slides)`);
  console.log(`FIT WARNINGS: ${warnings}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
