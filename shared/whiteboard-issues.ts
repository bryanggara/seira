import {
  boxesOverlap, elementBounds, overlapArea, pageIndex, SpatialGrid, textLines, textWidth, WHITEBOARD_LINE_HEIGHT, WHITEBOARD_PADDING,
  WHITEBOARD_TEXT_PX,
} from "./whiteboard-geometry.ts";
import { newRouteBudget, ObstacleIndex, routeArrow, segmentCrossesBox } from "./whiteboard-route.ts";
import type { RouteBudget } from "./whiteboard-route.ts";
import type { WhiteboardBox, WhiteboardElement, WhiteboardIssue } from "./whiteboard.ts";

const DEFAULT_LIMIT = 5;
const TOLERANCE = 1.1;
const OVERLAP_MIN = 0.1;
const OVERLAP_TYPES = new Set(["sticky", "shape", "text", "image", "table"]);

function percent(fraction: number): number {
  return Math.round(fraction * 100);
}

function overflow(el: WhiteboardElement): WhiteboardIssue | null {
  if (el.type !== "sticky" && el.type !== "shape") return null;
  const text = el.text ?? "";
  if (text === "") return null;
  const size = el.type === "shape" ? el.size ?? "m" : "m";
  const inner = Math.max(el.w - 2 * WHITEBOARD_PADDING, 1);
  const lines = textLines(text, size, inner);
  const need = lines.length * WHITEBOARD_TEXT_PX[size] * WHITEBOARD_LINE_HEIGHT + 2 * WHITEBOARD_PADDING;
  const tall = need / Math.max(el.h, 1);
  const broken = text.split(/\s+/).some((word) => textWidth(word, WHITEBOARD_TEXT_PX[size]) > inner * TOLERANCE);
  if (tall <= TOLERANCE && !broken) return null;
  const severity = tall > TOLERANCE ? Math.min(1, (tall - 1) / 2) : 0.2;
  const message = tall > TOLERANCE
    ? `The text of ${el.id} needs ${percent(tall)}% of its height.`
    : `A word in ${el.id} is wider than the box.`;
  return { kind: "text_overflow", ids: [el.id], severity, message };
}

function overlaps(elements: WhiteboardElement[], boxes: Map<string, WhiteboardBox>): WhiteboardIssue[] {
  const issues: WhiteboardIssue[] = [];
  const grid = new SpatialGrid();
  const candidates = elements.filter((el) => OVERLAP_TYPES.has(el.type));
  for (const el of candidates) grid.insert(el.id, boxes.get(el.id)!);
  const byId = new Map(candidates.map((el) => [el.id, el] as const));
  for (const el of candidates) {
    const box = boxes.get(el.id)!;
    for (const otherId of grid.query(box)) {
      if (otherId <= el.id) continue;
      const other = byId.get(otherId)!;
      if (el.group !== undefined && el.group === other.group) continue;
      const otherBox = boxes.get(otherId)!;
      if (!boxesOverlap(box, otherBox)) continue;
      const smaller = Math.min(box.w * box.h, otherBox.w * otherBox.h);
      if (smaller <= 0) continue;
      const share = overlapArea(box, otherBox) / smaller;
      if (share <= OVERLAP_MIN) continue;
      issues.push({ kind: "overlap", ids: [el.id, otherId], severity: Math.min(1, share), message: `Elements ${el.id} and ${otherId} overlap by ${percent(share)}%.` });
    }
  }
  return issues;
}

function crossings(
  page: WhiteboardElement[], byId: Map<string, WhiteboardElement>, boxes: Map<string, WhiteboardBox>, budget: RouteBudget,
): WhiteboardIssue[] {
  const issues: WhiteboardIssue[] = [];
  const solids = page.filter((el) => el.type === "sticky" || el.type === "shape");
  const index = new ObstacleIndex(solids.map((el) => boxes.get(el.id)!));
  const grid = new SpatialGrid();
  for (const solid of solids) grid.insert(solid.id, boxes.get(solid.id)!);
  for (const el of page) {
    if (el.type !== "arrow") continue;
    const line = routeArrow(el, byId, el.route === "elbow" ? index.near(el, byId) : [], budget);
    if (line.length < 2) continue;
    const xs = line.map((p) => p.x);
    const ys = line.map((p) => p.y);
    const reach = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    const ends = new Set([el.from, el.to].flatMap((end) => ("id" in end ? [end.id] : [])));
    for (const id of [...grid.query(reach)].sort()) {
      if (ends.has(id)) continue;
      const box = boxes.get(id)!;
      if (line.some((p, i) => i > 0 && segmentCrossesBox(line[i - 1]!, p, box))) {
        issues.push({ kind: "arrow_crosses", ids: [el.id, id], severity: 0.6, message: `Arrow ${el.id} runs through ${id}.` });
      }
    }
  }
  return issues;
}

function outsideFrames(page: WhiteboardElement[], boxes: Map<string, WhiteboardBox>): WhiteboardIssue[] {
  const issues: WhiteboardIssue[] = [];
  const frames = page.filter((el) => el.type === "frame");
  for (const frame of frames) {
    const frameBox = boxes.get(frame.id)!;
    for (const el of page) {
      if (el.type === "frame" || el.type === "arrow") continue;
      const box = boxes.get(el.id)!;
      const area = box.w * box.h;
      if (area <= 0) continue;
      const inside = overlapArea(box, frameBox) / area;
      if (inside <= 0.001 || inside >= 0.999) continue;
      issues.push({ kind: "outside_frame", ids: [el.id, frame.id], severity: Math.min(1, 1 - inside), message: `Element ${el.id} crosses the edge of frame ${frame.id}.` });
    }
  }
  return issues;
}

/** Layout problems found without a render. The worst come first, and the issues that touch `focus` come before those. */
export function boardIssues(
  page: WhiteboardElement[],
  opts: { limit?: number; focus?: Set<string>; routeBudget?: RouteBudget } = {},
): { issues: WhiteboardIssue[]; more: number } {
  const byId = pageIndex(page);
  const boxes = new Map(page.map((el) => [el.id, elementBounds(el, byId)] as const));
  const all: WhiteboardIssue[] = [];
  for (const el of page) {
    const issue = overflow(el);
    if (issue) all.push(issue);
  }
  all.push(...overlaps(page, boxes), ...crossings(page, byId, boxes, opts.routeBudget ?? newRouteBudget()), ...outsideFrames(page, boxes));

  const focus = opts.focus;
  const touches = (issue: WhiteboardIssue) => (focus && issue.ids.some((id) => focus.has(id)) ? 0 : 1);
  all.sort((a, b) => touches(a) - touches(b) || b.severity - a.severity || a.kind.localeCompare(b.kind) || a.ids.join(",").localeCompare(b.ids.join(",")));
  const limit = Math.max(0, opts.limit ?? DEFAULT_LIMIT);
  return { issues: all.slice(0, limit), more: Math.max(0, all.length - limit) };
}
