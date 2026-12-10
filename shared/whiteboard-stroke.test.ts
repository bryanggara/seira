import { describe, expect, it } from "vitest";

import { simplifyStroke } from "./whiteboard-stroke.ts";
import { WHITEBOARD_LIMITS } from "./whiteboard.ts";

function wave(count: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) out.push(i * 0.37, Math.sin(i / 7) * 200 + Math.cos(i / 3) * 5.5);
  return out;
}

describe("simplifyStroke", () => {
  it("keeps a short stroke and rounds it to integers", () => {
    expect(simplifyStroke([0.4, 0.6, 10.2, 5.5, 20.9, 20.1])).toEqual([0, 1, 10, 6, 21, 20]);
  });

  it("reduces 20,000 points to 2,000 or fewer with integer coordinates", () => {
    const out = simplifyStroke(wave(20_000));
    expect(out.length / 2).toBeLessThanOrEqual(WHITEBOARD_LIMITS.strokePoints);
    expect(out.length % 2).toBe(0);
    expect(out.every(Number.isInteger)).toBe(true);
  });

  it("keeps the first and last point and the order", () => {
    const input = wave(5_000).map(Math.round);
    const out = simplifyStroke(input, 100);
    expect(out.slice(0, 2)).toEqual(input.slice(0, 2));
    expect(out.slice(-2)).toEqual(input.slice(-2));
    const xs = out.filter((_, i) => i % 2 === 0);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
  });

  it("honours a smaller max", () => {
    expect(simplifyStroke(wave(3_000), 50).length / 2).toBeLessThanOrEqual(50);
  });

  it("removes points on a straight line first", () => {
    const line: number[] = [];
    for (let i = 0; i <= 3_000; i += 1) line.push(i, i * 2);
    expect(simplifyStroke(line, 2_000)).toEqual([0, 0, 3_000, 6_000]);
  });

  it("reduces heavy noise to the max", () => {
    const noise: number[] = [];
    for (let i = 0; i < 400; i += 1) noise.push(i % 2 === 0 ? 0 : 1_000_000, i);
    const out = simplifyStroke(noise, 10);
    expect(out.length / 2).toBeLessThanOrEqual(10);
    expect(out.slice(0, 2)).toEqual([0, 0]);
  });

  it("handles empty, single and odd input", () => {
    expect(simplifyStroke([])).toEqual([]);
    expect(simplifyStroke([3, 4])).toEqual([3, 4]);
    expect(simplifyStroke([1, 2, 3])).toEqual([1, 2]);
  });

  it("drops repeated points", () => {
    expect(simplifyStroke([5, 5, 5, 5, 5, 5])).toEqual([5, 5]);
  });
});
