import { getStroke } from "perfect-freehand";

import type { WhiteboardPoint } from "./whiteboard-geometry.ts";
import type { WhiteboardBox, WhiteboardShapeKind } from "./whiteboard.ts";

/** The font family of text in a marker element. The desktop loads Caveat only while a page has a marker element. */
export const MARKER_FONT_FAMILY = "Caveat, 'Segoe Print', 'Bradley Hand', 'Comic Sans MS', cursive";
export const MARKER_WIDTH = 3;
const JITTER = 1.6;
const STEP = 28;

/** A stable number from an element id, so the same element is wobbly the same way on every screen and in every render. */
export function markerSeed(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function random(seed: number): () => number {
  let a = seed || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296);
  };
}

function along(from: WhiteboardPoint, to: WhiteboardPoint): WhiteboardPoint[] {
  const count = Math.max(1, Math.round(Math.hypot(to.x - from.x, to.y - from.y) / STEP));
  return Array.from({ length: count }, (_, i) => ({ x: from.x + ((to.x - from.x) * i) / count, y: from.y + ((to.y - from.y) * i) / count }));
}

/** The corners of a closed outline, with points between them every 28 units. */
export function sampleLoop(corners: readonly WhiteboardPoint[]): WhiteboardPoint[] {
  return corners.flatMap((corner, i) => along(corner, corners[(i + 1) % corners.length]!));
}

/** The outline of a shape as the path of a marker line. Round kinds follow an ellipse; the others follow the box or the polygon. */
export function shapeLoop(kind: WhiteboardShapeKind, { x, y, w, h }: WhiteboardBox): WhiteboardPoint[] {
  if (kind === "ellipse" || kind === "cloud") {
    const count = Math.max(16, Math.min(64, Math.round((Math.PI * (w + h)) / STEP)));
    return Array.from({ length: count }, (_, i) => {
      const angle = (i / count) * Math.PI * 2;
      return { x: x + w / 2 + (Math.cos(angle) * w) / 2, y: y + h / 2 + (Math.sin(angle) * h) / 2 };
    });
  }
  if (kind === "diamond") return sampleLoop([{ x: x + w / 2, y }, { x: x + w, y: y + h / 2 }, { x: x + w / 2, y: y + h }, { x, y: y + h / 2 }]);
  if (kind === "hexagon") {
    return sampleLoop([{ x: x + w * 0.25, y }, { x: x + w * 0.75, y }, { x: x + w, y: y + h / 2 }, { x: x + w * 0.75, y: y + h }, { x: x + w * 0.25, y: y + h }, { x, y: y + h / 2 }]);
  }
  return boxLoop({ x, y, w, h });
}

export function boxLoop({ x, y, w, h }: WhiteboardBox): WhiteboardPoint[] {
  return sampleLoop([{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]);
}

function pathOf(outline: number[][]): string {
  if (outline.length === 0) return "";
  let d = `M${outline[0]![0]!.toFixed(1)},${outline[0]![1]!.toFixed(1)}`;
  for (let i = 1; i < outline.length; i += 1) d += ` L${outline[i]![0]!.toFixed(1)},${outline[i]![1]!.toFixed(1)}`;
  return `${d} Z`;
}

/** A filled path that looks like a line drawn by a marker through `points`. A closed loop overshoots its start a little,
 * as a hand does. The wobble comes only from `id`, so it never changes between draws. */
export function markerPath(points: readonly WhiteboardPoint[], id: string, closed: boolean): string {
  if (points.length < 2) return "";
  const next = random(markerSeed(id));
  const wobble = () => (next() - 0.5) * 2 * JITTER;
  const base = closed ? [...points, points[0]!, points[1]!] : points;
  const moved = base.map((p): [number, number] => [p.x + wobble(), p.y + wobble()]);
  return pathOf(getStroke(moved, { size: MARKER_WIDTH, thinning: 0, smoothing: 0.6, streamline: 0.35, simulatePressure: false, last: !closed }));
}

/** The line of an arrow (its corners, ends included) as a marker line. */
export function markerLine(line: readonly WhiteboardPoint[], id: string): string {
  const points = line.flatMap((point, i) => (i === 0 ? [point] : along(line[i - 1]!, point).slice(1).concat(point)));
  return markerPath(points, id, false);
}
