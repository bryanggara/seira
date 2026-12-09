import { describe, expect, it } from "vitest";

import { boxesOverlap } from "./whiteboard-geometry.ts";
import { placeElements, type PlaceRequest } from "./whiteboard-place.ts";
import type { WhiteboardElement, WhiteboardSticky } from "./whiteboard.ts";

const base = { page: "p1", z: "a", rev: 1, by: { kind: "person", id: "u" }, updatedAt: 0 } as const;
const sticky = (id: string, x: number, y: number, w = 100, h = 80): WhiteboardSticky =>
  ({ ...base, id, type: "sticky", x, y, w, h, text: "", color: "yellow" });
const add = (index: number, w = 100, h = 60, rest: Partial<PlaceRequest> = {}): PlaceRequest => ({ index, w, h, ...rest });

function placed(page: WhiteboardElement[], adds: PlaceRequest[], layout?: Parameters<typeof placeElements>[2]) {
  const result = placeElements(page, adds, layout);
  if (!result.ok) throw new Error(result.message);
  return result.positions;
}

function noOverlap(adds: PlaceRequest[], positions: Map<number, { x: number; y: number }>) {
  const boxes = adds.map((a) => ({ ...positions.get(a.index)!, w: a.w, h: a.h }));
  for (let i = 0; i < boxes.length; i += 1) for (let j = i + 1; j < boxes.length; j += 1) expect(boxesOverlap(boxes[i]!, boxes[j]!)).toBe(false);
}

describe("placeElements: near", () => {
  const target = sticky("t", 200, 200, 100, 80);

  it("puts the box on each side at the gap, centred on the cross axis", () => {
    const right = placed([target], [add(0, 60, 40, { near: { id: "t", side: "right" } })]).get(0)!;
    expect(right).toEqual({ x: 300 + 48, y: 240 - 20 });
    const left = placed([target], [add(0, 60, 40, { near: { id: "t", side: "left", gap: 10 } })]).get(0)!;
    expect(left).toEqual({ x: 200 - 10 - 60, y: 220 });
    const bottom = placed([target], [add(0, 60, 40, { near: { id: "t", side: "bottom" } })]).get(0)!;
    expect(bottom).toEqual({ x: 250 - 30, y: 280 + 48 });
    const top = placed([target], [add(0, 60, 40, { near: { id: "t", side: "top" } })]).get(0)!;
    expect(top).toEqual({ x: 220, y: 200 - 48 - 40 });
  });

  it("moves further out when the spot is taken", () => {
    const page = [target, sticky("n", 348, 200, 100, 80)];
    const request = add(0, 60, 40, { near: { id: "t", side: "right" } });
    const spot = placed(page, [request]).get(0)!;
    expect(spot.x).toBeGreaterThanOrEqual(448);
    expect(boxesOverlap({ ...spot, w: 60, h: 40 }, { x: 348, y: 200, w: 100, h: 80 })).toBe(false);
  });

  it("does not let two adds near the same target overlap", () => {
    const adds = [add(0, 80, 80, { near: { id: "t", side: "right" } }), add(1, 80, 80, { near: { id: "t", side: "right" } })];
    noOverlap(adds, placed([target], adds));
  });

  it("gives ok false for an unknown target", () => {
    const result = placeElements([target], [add(3, 10, 10, { near: { id: "nope", side: "right" } })]);
    expect(result).toMatchObject({ ok: false, index: 3 });
    const arrowEnd: WhiteboardElement = { ...base, id: "a1", type: "arrow", from: { x: 0, y: 0 }, to: { x: 5, y: 5 } };
    expect(placeElements([arrowEnd], [add(0, 10, 10, { near: { id: "a1", side: "top" } })]).ok).toBe(false);
  });

  it("keeps an explicit position", () => {
    expect(placed([target], [add(0, 10, 10, { x: 5, y: 6 })]).get(0)).toEqual({ x: 5, y: 6 });
  });
});

describe("placeElements: layout", () => {
  it("lays out a row at the gap in index order", () => {
    const adds = [add(0, 100, 60), add(1, 50, 60), add(2, 70, 60)];
    const p = placed([], adds, { kind: "row", gap: 20, at: { x: 10, y: 10 } });
    expect(p.get(0)).toEqual({ x: 10, y: 10 });
    expect(p.get(1)).toEqual({ x: 130, y: 10 });
    expect(p.get(2)).toEqual({ x: 200, y: 10 });
  });

  it("centres a row on its cross axis", () => {
    const p = placed([], [add(0, 100, 100), add(1, 100, 40)], { kind: "row", gap: 10, at: { x: 0, y: 0 } });
    expect(p.get(1)).toEqual({ x: 110, y: 30 });
  });

  it("lays out a column at the gap", () => {
    const adds = [add(0, 100, 60), add(1, 100, 40), add(2, 100, 30)];
    const p = placed([], adds, { kind: "column", gap: 24, at: { x: 0, y: 0 } });
    expect(p.get(1)).toEqual({ x: 0, y: 84 });
    expect(p.get(2)).toEqual({ x: 0, y: 148 });
  });

  it("lays out a grid with the default columns", () => {
    const adds = [0, 1, 2, 3, 4].map((i) => add(i, 100, 50));
    const p = placed([], adds, { kind: "grid", gap: 10, at: { x: 0, y: 0 } });
    expect(p.get(0)).toEqual({ x: 0, y: 0 });
    expect(p.get(2)).toEqual({ x: 220, y: 0 });
    expect(p.get(3)).toEqual({ x: 0, y: 60 });
    expect(p.get(4)).toEqual({ x: 110, y: 60 });
    noOverlap(adds, p);
  });

  it("lays out a grid with set columns and mixed sizes without overlap", () => {
    const adds = [add(0, 200, 100), add(1, 50, 50), add(2, 80, 120), add(3, 60, 60)];
    const p = placed([], adds, { kind: "grid", columns: 2, at: { x: 0, y: 0 } });
    expect(p.get(1)!.x).toBe(200 + 48);
    expect(p.get(2)!.y).toBe(100 + 48);
    noOverlap(adds, p);
  });

  it("uses a default gap of 48", () => {
    const p = placed([], [add(0, 100, 60), add(1, 100, 60)], { kind: "row", at: { x: 0, y: 0 } });
    expect(p.get(1)!.x).toBe(148);
  });

  it("starts beside a target", () => {
    const target = sticky("t", 0, 0, 100, 100);
    const adds = [add(0, 80, 40), add(1, 80, 40)];
    const p = placed([target], adds, { kind: "column", gap: 20, near: { id: "t", side: "right", gap: 30 } });
    expect(p.get(0)!.x).toBe(130);
    expect(p.get(0)!.y).toBe(50 - 50);
    noOverlap(adds, p);
  });

  it("moves the whole group down until it overlaps nothing", () => {
    const page = [sticky("a", 0, 0, 400, 100), sticky("b", 0, 150, 400, 100)];
    const adds = [add(0, 100, 50), add(1, 100, 50)];
    const p = placed(page, adds, { kind: "row", gap: 20, at: { x: 10, y: 10 } });
    for (const a of adds) {
      const box = { ...p.get(a.index)!, w: a.w, h: a.h };
      for (const el of page) expect(boxesOverlap(box, { x: el.type === "sticky" ? el.x : 0, y: el.type === "sticky" ? el.y : 0, w: 400, h: 100 })).toBe(false);
    }
    expect(p.get(1)!.x - p.get(0)!.x).toBe(120);
    expect(p.get(0)!.y).toBe(p.get(1)!.y);
    expect(p.get(0)!.y).toBeGreaterThanOrEqual(250);
  });

  it("goes beside the page content when nothing says where", () => {
    const p = placed([sticky("a", 0, 0, 100, 100)], [add(0, 40, 40)], { kind: "column" });
    expect(p.get(0)).toEqual({ x: 148, y: 0 });
    expect(placed([], [add(0, 40, 40)]).get(0)).toEqual({ x: 0, y: 0 });
  });

  it("keeps adds with their own near and explicit positions out of the layout", () => {
    const target = sticky("t", 500, 500, 100, 100);
    const adds = [add(0, 50, 50, { x: 0, y: 0 }), add(1, 50, 50, { near: { id: "t", side: "top" } }), add(2, 50, 50), add(3, 50, 50)];
    const p = placed([target], adds, { kind: "row", gap: 10, at: { x: 0, y: 0 } });
    expect(p.get(0)).toEqual({ x: 0, y: 0 });
    expect(p.get(1)).toEqual({ x: 525, y: 500 - 48 - 50 });
    expect(p.get(3)!.x - p.get(2)!.x).toBe(60);
    noOverlap(adds, p);
  });

  it("ignores frames and arrows as obstacles", () => {
    const frame: WhiteboardElement = { ...base, id: "f", type: "frame", x: 0, y: 0, w: 1000, h: 1000, title: "F" };
    const arrow: WhiteboardElement = { ...base, id: "e", type: "arrow", from: { x: 0, y: 0 }, to: { x: 500, y: 500 } };
    expect(placed([frame, arrow], [add(0, 40, 40)], { kind: "row", at: { x: 100, y: 100 } }).get(0)).toEqual({ x: 100, y: 100 });
  });

  it("clamps a huge or bad column count", () => {
    const adds = [0, 1, 2].map((i) => add(i, 10, 10));
    const huge = placed([], adds, { kind: "grid", columns: 1e12, gap: 5, at: { x: 0, y: 0 } });
    expect(huge.get(2)).toEqual({ x: 30, y: 0 });
    const bad = placed([], adds, { kind: "grid", columns: Number.NaN, gap: 5, at: { x: 0, y: 0 } });
    expect(bad.get(2)).toEqual({ x: 0, y: 15 });
    const zero = placed([], adds, { kind: "grid", columns: -4, gap: 5, at: { x: 0, y: 0 } });
    expect(zero.get(2)).toEqual({ x: 0, y: 30 });
    const infinite = placed([], adds, { kind: "grid", columns: Number.POSITIVE_INFINITY, gap: 5, at: { x: 0, y: 0 } });
    expect(infinite.get(2)).toEqual({ x: 0, y: 15 });
  });
});
