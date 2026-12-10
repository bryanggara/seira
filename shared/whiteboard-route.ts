import { resolveArrow, SpatialGrid } from "./whiteboard-geometry.ts";
import type { WhiteboardPoint } from "./whiteboard-geometry.ts";
import type { WhiteboardArrow, WhiteboardBox, WhiteboardElement, WhiteboardSide } from "./whiteboard.ts";

export const ROUTE_BUDGET = 400;
const REACH = 416;
const INFLATE = 16;
const STUB = 16;
const MAX_BENDS = 4;
const MAX_CANDIDATES = 9;
const DIRECTION: Record<WhiteboardSide, WhiteboardPoint> = {
  top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 },
};

function inflate(box: WhiteboardBox): WhiteboardBox {
  return { x: box.x - INFLATE, y: box.y - INFLATE, w: box.w + 2 * INFLATE, h: box.h + 2 * INFLATE };
}

function sameBox(a: WhiteboardBox, b: WhiteboardBox): boolean {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

/** True when a segment passes through the inside of a box. Touching the edge or a corner does not count. */
export function segmentCrossesBox(a: WhiteboardPoint, b: WhiteboardPoint, box: WhiteboardBox): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dx === 0 && dy === 0) return false;
  const edges: Array<[number, number]> = [
    [-dx, a.x - box.x],
    [dx, box.x + box.w - a.x],
    [-dy, a.y - box.y],
    [dy, box.y + box.h - a.y],
  ];
  let t0 = 0;
  let t1 = 1;
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q <= 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
  }
  return t0 < t1;
}

function dedupe(points: WhiteboardPoint[]): WhiteboardPoint[] {
  return points.filter((p, i) => i === 0 || p.x !== points[i - 1]!.x || p.y !== points[i - 1]!.y);
}

function reverses(points: WhiteboardPoint[]): boolean {
  for (let i = 2; i < points.length; i += 1) {
    const a = points[i - 2]!;
    const b = points[i - 1]!;
    const c = points[i]!;
    const dx1 = Math.sign(b.x - a.x);
    const dy1 = Math.sign(b.y - a.y);
    if (dx1 * Math.sign(c.x - b.x) < 0 || dy1 * Math.sign(c.y - b.y) < 0) return true;
  }
  return false;
}

function straighten(points: WhiteboardPoint[]): WhiteboardPoint[] {
  const out: WhiteboardPoint[] = [];
  for (const p of points) {
    while (out.length >= 2) {
      const a = out[out.length - 2]!;
      const b = out[out.length - 1]!;
      if ((a.x === b.x && b.x === p.x) || (a.y === b.y && b.y === p.y)) out.pop();
      else break;
    }
    out.push(p);
  }
  return out;
}

function bends(points: WhiteboardPoint[]): number {
  return Math.max(0, points.length - 2);
}

function length(points: WhiteboardPoint[]): number {
  let sum = 0;
  for (let i = 1; i < points.length; i += 1) sum += Math.abs(points[i]!.x - points[i - 1]!.x) + Math.abs(points[i]!.y - points[i - 1]!.y);
  return sum;
}

function clear(points: WhiteboardPoint[], blocks: WhiteboardBox[]): boolean {
  for (let i = 1; i < points.length; i += 1) {
    for (const block of blocks) if (segmentCrossesBox(points[i - 1]!, points[i]!, block)) return false;
  }
  return true;
}

function closest(values: number[], target: number): number[] {
  return [...new Set(values)].sort((a, b) => Math.abs(a - target) - Math.abs(b - target) || a - b).slice(0, MAX_CANDIDATES);
}

function shapes(s: WhiteboardPoint, e: WhiteboardPoint, blocks: WhiteboardBox[], deep: boolean): WhiteboardPoint[][] {
  const around = blocks.filter((b) => b.x < Math.max(s.x, e.x) + 400 && b.x + b.w > Math.min(s.x, e.x) - 400 && b.y < Math.max(s.y, e.y) + 400 && b.y + b.h > Math.min(s.y, e.y) - 400);
  const xs = [(s.x + e.x) / 2, s.x, e.x, Math.min(s.x, e.x) - 24, Math.max(s.x, e.x) + 24];
  const ys = [(s.y + e.y) / 2, s.y, e.y, Math.min(s.y, e.y) - 24, Math.max(s.y, e.y) + 24];
  for (const b of around) {
    xs.push(b.x, b.x + b.w);
    ys.push(b.y, b.y + b.h);
  }
  const cx = closest(xs, (s.x + e.x) / 2);
  const cy = closest(ys, (s.y + e.y) / 2);
  const out: WhiteboardPoint[][] = [
    [s, { x: e.x, y: s.y }, e],
    [s, { x: s.x, y: e.y }, e],
  ];
  for (const x of cx) out.push([s, { x, y: s.y }, { x, y: e.y }, e]);
  for (const y of cy) out.push([s, { x: s.x, y }, { x: e.x, y }, e]);
  if (!deep) return out;
  for (const xa of cx) for (const xb of cx) for (const y of cy) {
    if (xa !== xb) out.push([s, { x: xa, y: s.y }, { x: xa, y }, { x: xb, y }, { x: xb, y: e.y }, e]);
  }
  for (const ya of cy) for (const yb of cy) for (const x of cx) {
    if (ya !== yb) out.push([s, { x: s.x, y: ya }, { x, y: ya }, { x, y: yb }, { x: e.x, y: yb }, e]);
  }
  return out;
}

/** The number of elbow routes one render or one check may compute. After it, elbow arrows are drawn straight. */
export interface RouteBudget { elbows: number }

export function newRouteBudget(): RouteBudget {
  return { elbows: ROUTE_BUDGET };
}

/** Answers "which obstacles can matter to this arrow" from a grid, so a route never scans the whole page. */
export class ObstacleIndex {
  private readonly grid = new SpatialGrid();
  private readonly boxes: WhiteboardBox[];

  constructor(boxes: WhiteboardBox[]) {
    this.boxes = boxes;
    boxes.forEach((box, i) => this.grid.insert(String(i), box));
  }

  near(arrow: WhiteboardArrow, byId: Map<string, WhiteboardElement>): WhiteboardBox[] {
    const ends = resolveArrow(arrow, byId);
    if (!ends) return [];
    const x = Math.min(ends.from.x, ends.to.x) - REACH;
    const y = Math.min(ends.from.y, ends.to.y) - REACH;
    const query = { x, y, w: Math.abs(ends.from.x - ends.to.x) + 2 * REACH, h: Math.abs(ends.from.y - ends.to.y) + 2 * REACH };
    return [...this.grid.query(query)].map(Number).sort((a, b) => a - b).map((i) => this.boxes[i]!);
  }
}

/** The polyline of an arrow, from its start to its end. A straight arrow has two points. An elbow arrow has right
 * angles and at most 4 bends, and it avoids the obstacles (grown by 16) whenever such a path exists. The elements
 * at the two ends are not obstacles. */
export function routeArrow(
  arrow: WhiteboardArrow,
  byId: Map<string, WhiteboardElement>,
  obstacles: WhiteboardBox[],
  budget?: RouteBudget,
): WhiteboardPoint[] {
  const ends = resolveArrow(arrow, byId);
  if (!ends) return [];
  const start = { x: ends.from.x, y: ends.from.y };
  const end = { x: ends.to.x, y: ends.to.y };
  if (arrow.route !== "elbow") return [start, end];
  if (budget) {
    if (budget.elbows <= 0) return [start, end];
    budget.elbows -= 1;
  }

  const blocks = obstacles
    .filter((box) => !(ends.from.box && sameBox(box, ends.from.box)) && !(ends.to.box && sameBox(box, ends.to.box)))
    .map(inflate);
  const out = ends.from.side ? DIRECTION[ends.from.side] : null;
  const into = ends.to.side ? DIRECTION[ends.to.side] : null;
  const s = out ? { x: start.x + out.x * STUB, y: start.y + out.y * STUB } : start;
  const e = into ? { x: end.x + into.x * STUB, y: end.y + into.y * STUB } : end;

  const build = (deep: boolean) => shapes(s, e, blocks, deep)
    .map((middle) => dedupe([start, ...middle, end]))
    .filter((points) => !reverses(points))
    .map((points) => straighten(points))
    .filter((points) => bends(points) <= MAX_BENDS);
  let candidates = build(false);
  let free = candidates.filter((points) => clear(points, blocks));
  if (free.length === 0) {
    candidates = build(true);
    free = candidates.filter((points) => clear(points, blocks));
  }
  const pool = free.length > 0 ? free : candidates;
  if (pool.length === 0) return [start, { x: end.x, y: start.y }, end];
  const score = (points: WhiteboardPoint[]) => (free.length > 0 ? length(points) : bends(points) * 1e6 + length(points));
  return pool.reduce((best, points) => (score(points) < score(best) ? points : best));
}
