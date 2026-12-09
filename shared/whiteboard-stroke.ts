import { WHITEBOARD_LIMITS } from "./whiteboard.ts";

function distanceToLine(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const span = dx * dx + dy * dy;
  if (span === 0) return Math.hypot(px - ax, py - ay);
  return Math.abs(dy * px - dx * py + bx * ay - by * ax) / Math.sqrt(span);
}

function reduce(xs: number[], ys: number[], tolerance: number): number[] {
  const last = xs.length - 1;
  const keep = new Uint8Array(xs.length);
  keep[0] = 1;
  keep[last] = 1;
  const stack: Array<[number, number]> = [[0, last]];
  while (stack.length > 0) {
    const [from, to] = stack.pop()!;
    let far = -1;
    let worst = tolerance;
    for (let i = from + 1; i < to; i += 1) {
      const d = distanceToLine(xs[i]!, ys[i]!, xs[from]!, ys[from]!, xs[to]!, ys[to]!);
      if (d > worst) { worst = d; far = i; }
    }
    if (far < 0) continue;
    keep[far] = 1;
    stack.push([from, far], [far, to]);
  }
  const kept: number[] = [];
  for (let i = 0; i < xs.length; i += 1) if (keep[i]) kept.push(i);
  return kept;
}

/** Ramer-Douglas-Peucker on a flat list of x, y pairs. The tolerance grows until at most `max` points remain.
 * The output has integer coordinates. */
export function simplifyStroke(points: number[], max: number = WHITEBOARD_LIMITS.strokePoints): number[] {
  const count = Math.floor(points.length / 2);
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const x = Math.round(points[2 * i]!);
    const y = Math.round(points[2 * i + 1]!);
    if (xs.length > 0 && xs.at(-1) === x && ys.at(-1) === y) continue;
    xs.push(x);
    ys.push(y);
  }
  const cap = Math.max(2, Math.floor(max));
  const flat = (indexes: number[]) => indexes.flatMap((i) => [xs[i]!, ys[i]!]);
  if (xs.length <= cap) return flat(xs.map((_, i) => i));
  for (let tolerance = 0.5; ; tolerance *= 1.5) {
    const kept = reduce(xs, ys, tolerance);
    if (kept.length <= cap) return flat(kept);
  }
}
