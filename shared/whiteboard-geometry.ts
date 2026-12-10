import type {
  WhiteboardArrow, WhiteboardBox, WhiteboardElement, WhiteboardEnd, WhiteboardSide, WhiteboardTable, WhiteboardTextSize,
} from "./whiteboard.ts";

export const WHITEBOARD_TEXT_PX: Record<WhiteboardTextSize, number> = { s: 14, m: 16, l: 24, xl: 40 };
export const WHITEBOARD_LINE_HEIGHT = 1.35;
export const WHITEBOARD_PADDING = 12;
export const WHITEBOARD_CELL_PADDING = 8;
export const WHITEBOARD_CELL_SIZE: WhiteboardTextSize = "s";
export const WHITEBOARD_MIN_ROW = 36;

export interface WhiteboardPoint { x: number; y: number }
export interface ResolvedEnd extends WhiteboardPoint { box?: WhiteboardBox; side?: WhiteboardSide }

const NARROW = new Set("iljI.,:;!'|`");
const SMALL = new Set("ftr()[]{}-/\\\"*");
const WIDE = new Set("mwMW@%");
const CHAR_WIDTH = { space: 0.27, narrow: 0.27, small: 0.36, lower: 0.56, upper: 0.66, digit: 0.6, wide: 0.88, symbol: 0.6, cjk: 1 };

/** The width of one character as a fraction of the font size, measured for Geist Sans. */
export function charWidth(char: string): number {
  if (char === " ") return CHAR_WIDTH.space;
  if (NARROW.has(char)) return CHAR_WIDTH.narrow;
  if (SMALL.has(char)) return CHAR_WIDTH.small;
  if (WIDE.has(char)) return CHAR_WIDTH.wide;
  if (char >= "0" && char <= "9") return CHAR_WIDTH.digit;
  if (char >= "A" && char <= "Z") return CHAR_WIDTH.upper;
  if (char >= "a" && char <= "z") return CHAR_WIDTH.lower;
  const code = char.codePointAt(0) ?? 0;
  if (code >= 0x2e80) return CHAR_WIDTH.cjk;
  return code < 0x250 ? CHAR_WIDTH.symbol : CHAR_WIDTH.cjk;
}

export function textWidth(text: string, px: number): number {
  let sum = 0;
  for (const char of text) sum += charWidth(char);
  return sum * px;
}

function wrapParagraph(paragraph: string, px: number, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  let lineWidth = 0;
  const space = charWidth(" ") * px;
  const flush = () => {
    lines.push(line);
    line = "";
    lineWidth = 0;
  };
  for (const word of paragraph.split(" ")) {
    if (word === "") continue;
    const wordWidth = textWidth(word, px);
    if (line !== "" && lineWidth + space + wordWidth <= width) {
      line += ` ${word}`;
      lineWidth += space + wordWidth;
      continue;
    }
    if (line !== "") flush();
    if (wordWidth <= width) {
      line = word;
      lineWidth = wordWidth;
      continue;
    }
    for (const char of word) {
      const w = charWidth(char) * px;
      if (line !== "" && lineWidth + w > width) flush();
      line += char;
      lineWidth += w;
    }
  }
  if (line !== "" || lines.length === 0) flush();
  return lines;
}

/** Word wrap. A word longer than `width` breaks at a character. Each `\n` starts a new line. */
export function textLines(text: string, size: WhiteboardTextSize, width: number): string[] {
  const px = WHITEBOARD_TEXT_PX[size];
  const limit = Math.max(width, px * 0.6);
  return text.replace(/\r\n?/g, "\n").split("\n").flatMap((paragraph) => wrapParagraph(paragraph, px, limit));
}

export function textHeight(text: string, size: WhiteboardTextSize, width: number): number {
  return textLines(text, size, width).length * WHITEBOARD_TEXT_PX[size] * WHITEBOARD_LINE_HEIGHT;
}

export function tableColumns(table: WhiteboardTable): number {
  return Math.max(1, ...table.rows.map((row) => row.length));
}

/** Column width and the height of each row. A row grows with its tallest cell. */
export function tableLayout(table: WhiteboardTable): { colWidth: number; rowHeights: number[]; height: number } {
  const colWidth = table.w / tableColumns(table);
  const rowHeights = table.rows.map((row) => {
    let tallest = 0;
    for (const cell of row) tallest = Math.max(tallest, textHeight(cell, WHITEBOARD_CELL_SIZE, colWidth - 2 * WHITEBOARD_CELL_PADDING));
    return Math.max(WHITEBOARD_MIN_ROW, tallest + 2 * WHITEBOARD_CELL_PADDING);
  });
  return { colWidth, rowHeights, height: rowHeights.reduce((sum, h) => sum + h, 0) };
}

export function anchorPoint(box: WhiteboardBox, side: WhiteboardSide): WhiteboardPoint {
  switch (side) {
    case "top": return { x: box.x + box.w / 2, y: box.y };
    case "bottom": return { x: box.x + box.w / 2, y: box.y + box.h };
    case "left": return { x: box.x, y: box.y + box.h / 2 };
    case "right": return { x: box.x + box.w, y: box.y + box.h / 2 };
  }
}

function sideToward(box: WhiteboardBox, target: WhiteboardPoint): WhiteboardSide {
  const dx = target.x - (box.x + box.w / 2);
  const dy = target.y - (box.y + box.h / 2);
  if (Math.abs(dx) / Math.max(box.w / 2, 1) >= Math.abs(dy) / Math.max(box.h / 2, 1)) return dx >= 0 ? "right" : "left";
  return dy >= 0 ? "bottom" : "top";
}

function strokeBox(el: Extract<WhiteboardElement, { type: "stroke" }>): WhiteboardBox {
  let minX = 0;
  let minY = 0;
  let maxX = 0;
  let maxY = 0;
  for (let i = 0; i + 1 < el.points.length; i += 2) {
    const px = el.points[i]!;
    const py = el.points[i + 1]!;
    if (i === 0) { minX = maxX = px; minY = maxY = py; continue; }
    minX = Math.min(minX, px); maxX = Math.max(maxX, px);
    minY = Math.min(minY, py); maxY = Math.max(maxY, py);
  }
  const half = el.width / 2;
  return { x: el.x + minX - half, y: el.y + minY - half, w: maxX - minX + el.width, h: maxY - minY + el.width };
}

function pointsBox(points: WhiteboardPoint[]): WhiteboardBox {
  if (points.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

function endCenter(end: WhiteboardEnd, byId: Map<string, WhiteboardElement> | undefined): WhiteboardPoint | null {
  if (!("id" in end)) return { x: end.x, y: end.y };
  const target = byId?.get(end.id);
  if (!target || target.type === "arrow") return null;
  const box = elementBounds(target, byId);
  return { x: box.x + box.w / 2, y: box.y + box.h / 2 };
}

/** The point an arrow end sits on. `toward` is the other end of the arrow: it picks the side when the end names none. */
export function resolveEnd(
  end: WhiteboardEnd,
  byId: Map<string, WhiteboardElement>,
  toward?: WhiteboardPoint,
): ResolvedEnd | null {
  if (!("id" in end)) return { x: end.x, y: end.y };
  const target = byId.get(end.id);
  if (!target || target.type === "arrow") return null;
  const box = elementBounds(target, byId);
  const side = end.side ?? (toward ? sideToward(box, toward) : undefined);
  if (!side) return { x: box.x + box.w / 2, y: box.y + box.h / 2, box };
  return { ...anchorPoint(box, side), box, side };
}

/** Both ends of an arrow, resolved from element ids, so they follow the elements when these move. */
export function resolveArrow(arrow: WhiteboardArrow, byId: Map<string, WhiteboardElement>): { from: ResolvedEnd; to: ResolvedEnd } | null {
  const fromCenter = endCenter(arrow.from, byId);
  const toCenter = endCenter(arrow.to, byId);
  if (!fromCenter || !toCenter) return null;
  const from = resolveEnd(arrow.from, byId, toCenter);
  const to = resolveEnd(arrow.to, byId, fromCenter);
  return from && to ? { from, to } : null;
}

export function elementBounds(el: WhiteboardElement, byId?: Map<string, WhiteboardElement>): WhiteboardBox {
  switch (el.type) {
    case "text":
      return { x: el.x, y: el.y, w: el.w, h: Math.max(textHeight(el.text, el.size ?? "m", el.w), WHITEBOARD_TEXT_PX[el.size ?? "m"] * WHITEBOARD_LINE_HEIGHT) };
    case "table":
      return { x: el.x, y: el.y, w: el.w, h: tableLayout(el).height };
    case "stroke":
      return strokeBox(el);
    case "arrow": {
      const ends = byId ? resolveArrow(el, byId) : null;
      if (ends) return pointsBox([ends.from, ends.to]);
      const free = [el.from, el.to].filter((end): end is { x: number; y: number } => !("id" in end));
      return pointsBox(free);
    }
    default:
      return { x: el.x, y: el.y, w: el.w, h: el.h };
  }
}

export function boxesOverlap(a: WhiteboardBox, b: WhiteboardBox): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function overlapArea(a: WhiteboardBox, b: WhiteboardBox): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

export function pageIndex(page: readonly WhiteboardElement[]): Map<string, WhiteboardElement> {
  return new Map(page.map((el) => [el.id, el] as const));
}

const MAX_CELLS_PER_AXIS = 64;

function finiteBox(box: WhiteboardBox): boolean {
  return Number.isFinite(box.x) && Number.isFinite(box.y) && Number.isFinite(box.w) && Number.isFinite(box.h);
}

function touches(a: WhiteboardBox, b: WhiteboardBox): boolean {
  return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
}

/** A grid of square cells that answers "which boxes are near this box" without a scan. A box that would cover more
 * than 64 cells on one axis goes into a shared large bucket, and a box with a non-finite number is not kept. */
export class SpatialGrid {
  private readonly cell: number;
  private readonly cells = new Map<string, Set<string>>();
  private readonly boxes = new Map<string, { box: WhiteboardBox; keys: string[] | null }>();
  private readonly large = new Set<string>();

  constructor(cell = 512) {
    this.cell = cell;
  }

  private span(box: WhiteboardBox): { x0: number; x1: number; y0: number; y1: number } | null {
    const x0 = Math.floor(box.x / this.cell);
    const x1 = Math.floor((box.x + box.w) / this.cell);
    const y0 = Math.floor(box.y / this.cell);
    const y1 = Math.floor((box.y + box.h) / this.cell);
    return x1 - x0 + 1 > MAX_CELLS_PER_AXIS || y1 - y0 + 1 > MAX_CELLS_PER_AXIS ? null : { x0, x1, y0, y1 };
  }

  insert(id: string, box: WhiteboardBox): void {
    this.remove(id);
    if (!finiteBox(box)) return;
    const span = this.span(box);
    if (!span) {
      this.large.add(id);
      this.boxes.set(id, { box, keys: null });
      return;
    }
    const keys: string[] = [];
    for (let cx = span.x0; cx <= span.x1; cx += 1) for (let cy = span.y0; cy <= span.y1; cy += 1) keys.push(`${cx},${cy}`);
    for (const key of keys) {
      let ids = this.cells.get(key);
      if (!ids) this.cells.set(key, (ids = new Set()));
      ids.add(id);
    }
    this.boxes.set(id, { box, keys });
  }

  remove(id: string): void {
    const entry = this.boxes.get(id);
    if (!entry) return;
    this.large.delete(id);
    for (const key of entry.keys ?? []) {
      const ids = this.cells.get(key);
      if (!ids) continue;
      ids.delete(id);
      if (ids.size === 0) this.cells.delete(key);
    }
    this.boxes.delete(id);
  }

  query(box: WhiteboardBox): Set<string> {
    const found = new Set<string>();
    if (!finiteBox(box)) return found;
    const span = this.span(box);
    if (!span) {
      for (const [id, entry] of this.boxes) if (touches(entry.box, box)) found.add(id);
      return found;
    }
    for (let cx = span.x0; cx <= span.x1; cx += 1) {
      for (let cy = span.y0; cy <= span.y1; cy += 1) {
        for (const id of this.cells.get(`${cx},${cy}`) ?? []) {
          if (!found.has(id) && touches(this.boxes.get(id)!.box, box)) found.add(id);
        }
      }
    }
    for (const id of this.large) if (!found.has(id) && touches(this.boxes.get(id)!.box, box)) found.add(id);
    return found;
  }
}
