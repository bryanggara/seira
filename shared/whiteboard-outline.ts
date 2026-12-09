import { elementBounds, pageIndex } from "./whiteboard-geometry.ts";
import { WHITEBOARD_LIMITS } from "./whiteboard.ts";
import type { WhiteboardBox, WhiteboardElement, WhiteboardEnd, WhiteboardSummary } from "./whiteboard.ts";

const TEXT_CUT = 80;
const ROW_BAND = 24;

function cut(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = [...flat];
  return JSON.stringify(chars.length > TEXT_CUT ? `${chars.slice(0, TEXT_CUT - 1).join("")}…` : flat);
}

export function readingOrder(items: Array<{ el: WhiteboardElement; box: WhiteboardBox }>): Array<{ el: WhiteboardElement; box: WhiteboardBox }> {
  const byY = [...items].sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x || a.el.id.localeCompare(b.el.id));
  const rows: Array<Array<{ el: WhiteboardElement; box: WhiteboardBox }>> = [];
  let rowY = 0;
  for (const item of byY) {
    if (rows.length === 0 || item.box.y - rowY > ROW_BAND) {
      rows.push([]);
      rowY = item.box.y;
    }
    rows.at(-1)!.push(item);
  }
  return rows.flatMap((row) => row.sort((a, b) => a.box.x - b.box.x || a.el.id.localeCompare(b.el.id)));
}

function endText(end: WhiteboardEnd): string {
  if (!("id" in end)) return `(${Math.round(end.x)},${Math.round(end.y)})`;
  return end.side ? `${end.id}:${end.side}` : end.id;
}

function colorOf(el: WhiteboardElement): string | undefined {
  switch (el.type) {
    case "sticky": return el.color;
    case "shape": return el.fill ?? el.stroke;
    case "text": case "arrow": case "stroke": return el.color;
    default: return undefined;
  }
}

function textOf(el: WhiteboardElement): string | undefined {
  switch (el.type) {
    case "sticky": case "text": return el.text;
    case "shape": return el.text;
    case "frame": return el.title;
    case "image": return el.alt;
    case "table": return el.rows[0]?.join(" | ");
    default: return undefined;
  }
}

function elementLine(el: WhiteboardElement, box: WhiteboardBox): string {
  const r = (n: number) => Math.round(n);
  const kind = el.type === "shape" ? `${el.type}/${el.kind}` : el.type;
  const parts = [el.id, kind, `@${r(box.x)},${r(box.y)}`, `${r(box.w)}x${r(box.h)}`];
  const color = colorOf(el);
  if (color) parts.push(color);
  if (el.type === "table") parts.push(`rows=${el.rows.length}`);
  const text = textOf(el);
  if (text) parts.push(cut(text));
  if (el.type === "arrow") {
    parts.push(`${endText(el.from)} -> ${endText(el.to)}`);
    if (el.label) parts.push(`label ${cut(el.label)}`);
  }
  if (el.locked) parts.push("locked");
  if (el.hint) parts.push(`hint ${cut(el.hint)}`);
  return parts.join(" ");
}

function centreIn(box: WhiteboardBox, frame: WhiteboardBox): boolean {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  return cx >= frame.x && cx <= frame.x + frame.w && cy >= frame.y && cy <= frame.y + frame.h;
}

/** A text outline of one page for a bot: a header, then one line per element in reading order. A long page lists its
 * frames first. The outline stops at `maxLines` lines or `maxBytes` bytes and gives a `cursor` for the next part. */
export function outlineBoard(
  board: WhiteboardSummary,
  page: WhiteboardElement[],
  opts: { cursor?: string; frame?: string; maxLines?: number; maxBytes?: number; pageId?: string } = {},
): { text: string; cursor?: string; lines: number } {
  const maxLines = Math.max(2, opts.maxLines ?? WHITEBOARD_LIMITS.readLines);
  const maxBytes = opts.maxBytes ?? WHITEBOARD_LIMITS.readBytes;
  const byId = pageIndex(page);
  const items = page.map((el) => ({ el, box: elementBounds(el, byId) }));
  const pageId = opts.pageId ?? page[0]?.page;
  const pageName = board.pages.find((p) => p.id === pageId)?.name ?? board.pages[0]?.name ?? "";
  const header = `Board ${JSON.stringify(board.title)} | page ${JSON.stringify(pageName)} | seq ${board.seq} | ${page.length} elements`;

  let stream: string[];
  const frames = items.filter((item) => item.el.type === "frame");
  if (opts.frame !== undefined) {
    const frame = frames.find((item) => item.el.id === opts.frame);
    if (!frame) {
      stream = [`No frame ${JSON.stringify(opts.frame)} on this page.`];
    } else {
      const inside = items.filter((item) => item.el.id !== frame.el.id && centreIn(item.box, frame.box));
      stream = readingOrder(inside).map((item) => elementLine(item.el, item.box));
    }
  } else {
    const rest = items.filter((item) => item.el.type !== "frame" || page.length <= WHITEBOARD_LIMITS.readLines);
    stream = [];
    if (page.length > WHITEBOARD_LIMITS.readLines) {
      for (const frame of readingOrder(frames)) {
        const count = items.filter((item) => item.el.id !== frame.el.id && centreIn(item.box, frame.box)).length;
        const title = frame.el.type === "frame" ? frame.el.title : "";
        stream.push(`frame ${frame.el.id} ${cut(title)} ${count} elements @${Math.round(frame.box.x)},${Math.round(frame.box.y)} ${Math.round(frame.box.w)}x${Math.round(frame.box.h)}`);
      }
    }
    stream.push(...readingOrder(rest).map((item) => elementLine(item.el, item.box)));
  }

  const parsed = Number.parseInt(opts.cursor ?? "0", 10);
  let next = Number.isInteger(parsed) && parsed > 0 && parsed <= stream.length ? parsed : 0;
  const lines = [header];
  const encoder = new TextEncoder();
  let bytes = encoder.encode(header).length;
  while (next < stream.length && lines.length < maxLines) {
    const add = encoder.encode(stream[next]!).length + 1;
    if (bytes + add > maxBytes && lines.length > 1) break;
    lines.push(stream[next]!);
    bytes += add;
    next += 1;
  }
  const text = lines.join("\n");
  return next < stream.length ? { text, cursor: String(next), lines: lines.length } : { text, lines: lines.length };
}
