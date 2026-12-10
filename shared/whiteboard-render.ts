import {
  elementBounds, pageIndex, tableLayout, textLines, textWidth, WHITEBOARD_CELL_PADDING, WHITEBOARD_CELL_SIZE, WHITEBOARD_LINE_HEIGHT,
  WHITEBOARD_PADDING, WHITEBOARD_TEXT_PX,
} from "./whiteboard-geometry.ts";
import type { WhiteboardPoint } from "./whiteboard-geometry.ts";
import { boxLoop, MARKER_FONT_FAMILY, markerLine, markerPath, shapeLoop } from "./whiteboard-marker.ts";
import { backgroundColor, fillColor, inkColor, mutedColor } from "./whiteboard-palette.ts";
import type { WhiteboardTheme } from "./whiteboard-palette.ts";
import { newRouteBudget, ObstacleIndex, routeArrow } from "./whiteboard-route.ts";
import { num, shapeGeometry, shapeMarkup } from "./whiteboard-shape.ts";
import type { RouteBudget } from "./whiteboard-route.ts";
import { sanitizeBoardSvg } from "./whiteboard-svg.ts";
import type {
  WhiteboardArrow, WhiteboardBox, WhiteboardBrand, WhiteboardElement, WhiteboardShape, WhiteboardTextSize,
} from "./whiteboard.ts";

export interface RenderOptions {
  theme?: WhiteboardTheme;
  maxElements?: number;
  brand?: WhiteboardBrand;
  imageUrl?: (attachment: string) => string | null;
  padding?: number;
  background?: boolean;
  routeBudget?: RouteBudget;
}

const FONT = "Geist, -apple-system, Segoe UI, system-ui, sans-serif";
const FRAME_TITLE_PX = 14;
const ARROW_HEAD = 10;
const LABEL_SIZE: WhiteboardTextSize = "s";

function stripControl(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0xfffe || code === 0xffff) continue;
    out += text[i];
  }
  return out;
}

function esc(value: string): string {
  return stripControl(value)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function area(box: WhiteboardBox): number {
  return box.w * box.h;
}

function union(a: WhiteboardBox, b: WhiteboardBox): WhiteboardBox {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

function byZ(a: WhiteboardElement, b: WhiteboardElement): number {
  return a.z < b.z ? -1 : a.z > b.z ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

interface Paint { theme: WhiteboardTheme; brand?: WhiteboardBrand }

function textBlock(
  text: string, size: WhiteboardTextSize, box: { x: number; y: number; w: number }, align: "left" | "center" | "right",
  fill: string, weight: "normal" | "bold" = "normal", hand = false,
): string {
  const px = WHITEBOARD_TEXT_PX[size];
  const lineHeight = px * WHITEBOARD_LINE_HEIGHT;
  const lines = textLines(text, size, box.w);
  const anchor = align === "center" ? "middle" : align === "right" ? "end" : "start";
  const x = align === "center" ? box.x + box.w / 2 : align === "right" ? box.x + box.w : box.x;
  const spans = lines.map((line, i) => `<tspan x="${num(x)}" y="${num(box.y + i * lineHeight + (lineHeight - px) / 2 + px * 0.8)}">${esc(line)}</tspan>`).join("");
  const extra = (weight === "bold" ? ' font-weight="700"' : "") + (hand ? ` font-family="${MARKER_FONT_FAMILY}"` : "");
  return `<text font-size="${px}" fill="${fill}" text-anchor="${anchor}"${extra}>${spans}</text>`;
}

function textHeightOf(text: string, size: WhiteboardTextSize, width: number): number {
  return textLines(text, size, width).length * WHITEBOARD_TEXT_PX[size] * WHITEBOARD_LINE_HEIGHT;
}

function shapePath(el: WhiteboardShape): string {
  return shapeMarkup(shapeGeometry(el.kind, el));
}

function drawShape(el: WhiteboardShape, paint: Paint): string {
  const fill = fillColor(el.fill, paint.theme, paint.brand);
  const stroke = inkColor(el.stroke, paint.theme, paint.brand);
  const hand = el.style === "marker";
  const geometry = hand
    ? `${shapePath(el)} fill="${fill}"/><path d="${markerPath(shapeLoop(el.kind, el), el.id, true)}" fill="${stroke}"/>`
    : `${shapePath(el)} fill="${fill}" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>`;
  const size = el.size ?? "m";
  const inner = Math.max(el.w - 2 * WHITEBOARD_PADDING, 1);
  const label = el.text ?? "";
  const shown = label !== "" ? label : el.hint ?? "";
  if (shown === "") return geometry;
  const color = label !== "" ? inkColor("ink", paint.theme, paint.brand) : mutedColor(paint.theme);
  const top = el.y + (el.h - textHeightOf(shown, size, inner)) / 2;
  return `${geometry}${textBlock(shown, size, { x: el.x + WHITEBOARD_PADDING, y: top, w: inner }, "center", color, "normal", hand)}`;
}

function drawSticky(el: Extract<WhiteboardElement, { type: "sticky" }>, paint: Paint): string {
  const ink = inkColor("ink", paint.theme, paint.brand);
  const hand = el.style === "marker";
  const edge = hand ? "" : ` stroke="${ink}" stroke-opacity="0.15"`;
  const outline = hand ? `<path d="${markerPath(boxLoop(el), el.id, true)}" fill="${ink}"/>` : "";
  const box = `<rect x="${num(el.x)}" y="${num(el.y)}" width="${num(el.w)}" height="${num(el.h)}" rx="4" fill="${fillColor(el.color, paint.theme, paint.brand)}"${edge}/>${outline}`;
  const shown = el.text !== "" ? el.text : el.hint ?? "";
  if (shown === "") return box;
  const color = el.text !== "" ? ink : mutedColor(paint.theme);
  return `${box}${textBlock(shown, "m", { x: el.x + WHITEBOARD_PADDING, y: el.y + WHITEBOARD_PADDING, w: Math.max(el.w - 2 * WHITEBOARD_PADDING, 1) }, "left", color, "normal", hand)}`;
}

function drawText(el: Extract<WhiteboardElement, { type: "text" }>, paint: Paint): string {
  const shown = el.text !== "" ? el.text : el.hint ?? "";
  if (shown === "") return "";
  const color = el.text !== "" ? inkColor(el.color, paint.theme, paint.brand) : mutedColor(paint.theme);
  return textBlock(shown, el.size ?? "m", { x: el.x, y: el.y, w: el.w }, el.align ?? "left", color, el.weight ?? "normal", el.style === "marker");
}

function drawFrame(el: Extract<WhiteboardElement, { type: "frame" }>, paint: Paint): string {
  const muted = mutedColor(paint.theme);
  const hand = el.style === "marker";
  const rect = hand
    ? `<path d="${markerPath(boxLoop(el), el.id, true)}" fill="${muted}"/>`
    : `<rect x="${num(el.x)}" y="${num(el.y)}" width="${num(el.w)}" height="${num(el.h)}" rx="6" fill="none" stroke="${muted}" stroke-width="1.5"/>`;
  const family = hand ? ` font-family="${MARKER_FONT_FAMILY}"` : "";
  const title = `<text x="${num(el.x)}" y="${num(el.y - 8)}" font-size="${FRAME_TITLE_PX}" fill="${muted}" font-weight="700"${family}>${esc(el.title)}</text>`;
  return rect + title;
}

function drawStroke(el: Extract<WhiteboardElement, { type: "stroke" }>, paint: Paint): string {
  const color = inkColor(el.color, paint.theme, paint.brand);
  const pts: WhiteboardPoint[] = [];
  for (let i = 0; i + 1 < el.points.length; i += 2) pts.push({ x: el.x + el.points[i]!, y: el.y + el.points[i + 1]! });
  if (pts.length === 0) return "";
  if (pts.length === 1) return `<circle cx="${num(pts[0]!.x)}" cy="${num(pts[0]!.y)}" r="${num(el.width / 2)}" fill="${color}"/>`;
  let d = `M${num(pts[0]!.x)},${num(pts[0]!.y)}`;
  for (let i = 1; i < pts.length - 1; i += 1) {
    const p = pts[i]!;
    const q = pts[i + 1]!;
    d += ` Q${num(p.x)},${num(p.y)} ${num((p.x + q.x) / 2)},${num((p.y + q.y) / 2)}`;
  }
  const last = pts.at(-1)!;
  d += ` L${num(last.x)},${num(last.y)}`;
  return `<path d="${d}" fill="none" stroke="${color}" stroke-width="${num(el.width)}" stroke-linecap="round" stroke-linejoin="round"/>`;
}

function drawImage(el: Extract<WhiteboardElement, { type: "image" }>, paint: Paint, imageUrl: RenderOptions["imageUrl"]): string {
  let href: string | null = null;
  if (el.attachment !== undefined) href = imageUrl?.(el.attachment) ?? null;
  else if (el.svg !== undefined) {
    const clean = sanitizeBoardSvg(el.svg);
    if (clean.ok) href = `data:image/svg+xml;base64,${base64(clean.svg)}`;
  }
  if (href !== null) {
    return `<image href="${esc(href)}" x="${num(el.x)}" y="${num(el.y)}" width="${num(el.w)}" height="${num(el.h)}" preserveAspectRatio="xMidYMid meet"/>`;
  }
  const muted = mutedColor(paint.theme);
  const box = `<rect x="${num(el.x)}" y="${num(el.y)}" width="${num(el.w)}" height="${num(el.h)}" rx="4" fill="${muted}" fill-opacity="0.15" stroke="${muted}" stroke-opacity="0.5"/>`;
  const inner = Math.max(el.w - 2 * WHITEBOARD_PADDING, 1);
  const top = el.y + Math.max(0, (el.h - textHeightOf(el.alt, "s", inner)) / 2);
  return `${box}${textBlock(el.alt, "s", { x: el.x + WHITEBOARD_PADDING, y: top, w: inner }, "center", muted)}`;
}

function drawTable(el: Extract<WhiteboardElement, { type: "table" }>, paint: Paint): string {
  const { colWidth, rowHeights } = tableLayout(el);
  const ink = inkColor("ink", paint.theme, paint.brand);
  const columns = Math.max(1, ...el.rows.map((row) => row.length));
  const fills = new Map((el.fills ?? []).map((f) => [`${f.r},${f.c}`, f.color] as const));
  let out = "";
  let y = el.y;
  el.rows.forEach((row, r) => {
    for (let c = 0; c < columns; c += 1) {
      const x = el.x + c * colWidth;
      const fill = fillColor(fills.get(`${r},${c}`), paint.theme, paint.brand);
      out += `<rect x="${num(x)}" y="${num(y)}" width="${num(colWidth)}" height="${num(rowHeights[r]!)}" fill="${fill}" stroke="${ink}" stroke-opacity="0.35"/>`;
      const cell = row[c] ?? "";
      if (cell === "") continue;
      const top = y + (rowHeights[r]! - textHeightOf(cell, WHITEBOARD_CELL_SIZE, colWidth - 2 * WHITEBOARD_CELL_PADDING)) / 2;
      out += textBlock(cell, WHITEBOARD_CELL_SIZE, { x: x + WHITEBOARD_CELL_PADDING, y: top, w: colWidth - 2 * WHITEBOARD_CELL_PADDING }, "left", ink, r === 0 ? "bold" : "normal");
    }
    y += rowHeights[r]!;
  });
  return out;
}

function head(tip: WhiteboardPoint, from: WhiteboardPoint, color: string): string {
  const dx = tip.x - from.x;
  const dy = tip.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const bx = tip.x - ux * ARROW_HEAD;
  const by = tip.y - uy * ARROW_HEAD;
  const nx = -uy * ARROW_HEAD * 0.5;
  const ny = ux * ARROW_HEAD * 0.5;
  return `<polygon points="${num(tip.x)},${num(tip.y)} ${num(bx + nx)},${num(by + ny)} ${num(bx - nx)},${num(by - ny)}" fill="${color}"/>`;
}

function midpoint(line: WhiteboardPoint[]): WhiteboardPoint {
  let total = 0;
  for (let i = 1; i < line.length; i += 1) total += Math.hypot(line[i]!.x - line[i - 1]!.x, line[i]!.y - line[i - 1]!.y);
  let walk = total / 2;
  for (let i = 1; i < line.length; i += 1) {
    const seg = Math.hypot(line[i]!.x - line[i - 1]!.x, line[i]!.y - line[i - 1]!.y);
    if (walk <= seg && seg > 0) {
      const t = walk / seg;
      return { x: line[i - 1]!.x + (line[i]!.x - line[i - 1]!.x) * t, y: line[i - 1]!.y + (line[i]!.y - line[i - 1]!.y) * t };
    }
    walk -= seg;
  }
  return line[0]!;
}

function drawArrow(el: WhiteboardArrow, line: WhiteboardPoint[], paint: Paint): string {
  if (line.length < 2) return "";
  const color = inkColor(el.color, paint.theme, paint.brand);
  const points = line.map((p) => `${num(p.x)},${num(p.y)}`).join(" ");
  const dash = el.dash ? ' stroke-dasharray="8 6"' : "";
  const hand = el.style === "marker";
  let out = hand
    ? `<path d="${markerLine(line, el.id)}" fill="${color}"/>`
    : `<polyline points="${points}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round"${dash}/>`;
  const heads = el.head ?? "end";
  if (heads !== "none") out += head(line.at(-1)!, line.at(-2)!, color);
  if (heads === "both") out += head(line[0]!, line[1]!, color);
  if (el.label) {
    const mid = midpoint(line);
    const px = WHITEBOARD_TEXT_PX[LABEL_SIZE];
    const lines = textLines(el.label, LABEL_SIZE, 228).slice(0, 2);
    const w = Math.max(...lines.map((line) => textWidth(line, px))) + 12;
    const boxH = lines.length * px * WHITEBOARD_LINE_HEIGHT + 6;
    out += `<rect x="${num(mid.x - w / 2)}" y="${num(mid.y - boxH / 2)}" width="${num(w)}" height="${num(boxH)}" rx="4" fill="${backgroundColor(paint.theme)}"/>`;
    out += textBlock(lines.join("\n"), LABEL_SIZE, { x: mid.x - w / 2 + 6, y: mid.y - boxH / 2 + 3, w: w - 12 }, "center", inkColor("ink", paint.theme, paint.brand), "normal", hand);
  }
  return out;
}

/** A standalone SVG of one page. The same function runs on the server and in the desktop app, so both draw the same
 * picture. The output depends only on the arguments. */
export function renderBoardSvg(page: WhiteboardElement[], opts: RenderOptions = {}): string {
  const theme = opts.theme ?? "light";
  const paint: Paint = { theme, brand: opts.brand };
  const padding = opts.padding ?? 32;
  const byId = pageIndex(page);
  let drawn = page;
  if (opts.maxElements !== undefined && page.length > opts.maxElements) {
    const sized = page.map((el) => ({ el, size: area(elementBounds(el, byId)) }));
    sized.sort((a, b) => b.size - a.size || byZ(a.el, b.el));
    drawn = sized.slice(0, Math.max(0, opts.maxElements)).map((s) => s.el);
  }
  drawn = [...drawn].sort(byZ);
  const index = new ObstacleIndex(drawn.filter((el) => el.type === "sticky" || el.type === "shape").map((el) => elementBounds(el, byId)));
  const budget = opts.routeBudget ?? newRouteBudget();

  const lines = new Map<string, WhiteboardPoint[]>();
  const extent: { box: WhiteboardBox | null } = { box: null };
  const grow = (box: WhiteboardBox) => { extent.box = extent.box ? union(extent.box, box) : box; };
  for (const el of drawn) {
    if (el.type === "arrow") {
      const line = routeArrow(el, byId, el.route === "elbow" ? index.near(el, byId) : [], budget);
      lines.set(el.id, line);
      if (line.length > 0) {
        const xs = line.map((p) => p.x);
        const ys = line.map((p) => p.y);
        grow({ x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) });
      }
    } else if (el.type === "frame") {
      grow({ x: el.x, y: el.y - FRAME_TITLE_PX - 12, w: el.w, h: el.h + FRAME_TITLE_PX + 12 });
    } else {
      grow(elementBounds(el, byId));
    }
  }
  const view: WhiteboardBox = extent.box ?? { x: 0, y: 0, w: 0, h: 0 };
  const vx = view.x - padding;
  const vy = view.y - padding;
  const vw = view.w + 2 * padding;
  const vh = view.h + 2 * padding;

  let body = "";
  for (const el of drawn) {
    switch (el.type) {
      case "frame": body += drawFrame(el, paint); break;
      case "sticky": body += drawSticky(el, paint); break;
      case "shape": body += drawShape(el, paint); break;
      case "text": body += drawText(el, paint); break;
      case "arrow": body += drawArrow(el, lines.get(el.id) ?? [], paint); break;
      case "stroke": body += drawStroke(el, paint); break;
      case "image": body += drawImage(el, paint, opts.imageUrl); break;
      case "table": body += drawTable(el, paint); break;
    }
  }
  const back = opts.background === false ? "" : `<rect x="${num(vx)}" y="${num(vy)}" width="${num(vw)}" height="${num(vh)}" fill="${backgroundColor(theme)}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${num(vx)} ${num(vy)} ${num(vw)} ${num(vh)}" width="${num(vw)}" height="${num(vh)}" font-family="${FONT}">${back}${body}</svg>`;
}
