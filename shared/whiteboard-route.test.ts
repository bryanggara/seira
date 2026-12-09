import { describe, expect, it } from "vitest";

import { pageIndex } from "./whiteboard-geometry.ts";
import { newRouteBudget, ObstacleIndex, ROUTE_BUDGET, routeArrow, segmentCrossesBox } from "./whiteboard-route.ts";
import type { WhiteboardArrow, WhiteboardBox, WhiteboardElement, WhiteboardSticky } from "./whiteboard.ts";

const base = { page: "p1", z: "a", rev: 1, by: { kind: "person", id: "u" }, updatedAt: 0 } as const;
const sticky = (id: string, x: number, y: number, w = 100, h = 80): WhiteboardSticky =>
  ({ ...base, id, type: "sticky", x, y, w, h, text: "", color: "yellow" });
const arrow = (from: WhiteboardArrow["from"], to: WhiteboardArrow["to"], route?: WhiteboardArrow["route"]): WhiteboardArrow =>
  ({ ...base, id: "e", type: "arrow", from, to, route });
const box = (el: WhiteboardSticky): WhiteboardBox => ({ x: el.x, y: el.y, w: el.w, h: el.h });

const bends = (points: Array<{ x: number; y: number }>) => points.length - 2;
const orthogonal = (points: Array<{ x: number; y: number }>) =>
  points.every((p, i) => i === 0 || p.x === points[i - 1]!.x || p.y === points[i - 1]!.y);
function crosses(points: Array<{ x: number; y: number }>, boxes: WhiteboardBox[]) {
  return points.some((p, i) => i > 0 && boxes.some((b) => segmentCrossesBox(points[i - 1]!, p, b)));
}
const grow = (b: WhiteboardBox): WhiteboardBox => ({ x: b.x - 16, y: b.y - 16, w: b.w + 32, h: b.h + 32 });

describe("segmentCrossesBox", () => {
  const b = { x: 10, y: 10, w: 20, h: 20 };
  it("detects a segment through the box", () => {
    expect(segmentCrossesBox({ x: 0, y: 20 }, { x: 40, y: 20 }, b)).toBe(true);
    expect(segmentCrossesBox({ x: 20, y: 0 }, { x: 20, y: 40 }, b)).toBe(true);
    expect(segmentCrossesBox({ x: 0, y: 0 }, { x: 40, y: 40 }, b)).toBe(true);
  });
  it("does not count touching or missing", () => {
    expect(segmentCrossesBox({ x: 0, y: 10 }, { x: 40, y: 10 }, b)).toBe(false);
    expect(segmentCrossesBox({ x: 10, y: 0 }, { x: 10, y: 40 }, b)).toBe(false);
    expect(segmentCrossesBox({ x: 0, y: 0 }, { x: 5, y: 40 }, b)).toBe(false);
    expect(segmentCrossesBox({ x: 0, y: 20 }, { x: 20, y: 0 }, b)).toBe(false);
    expect(segmentCrossesBox({ x: 25, y: 20 }, { x: 25, y: 20 }, b)).toBe(false);
  });
});

describe("routeArrow: straight", () => {
  const a = sticky("a", 0, 0);
  const c = sticky("c", 400, 0);

  it("returns two points", () => {
    const link = arrow({ id: "a", side: "right" }, { id: "c", side: "left" });
    expect(routeArrow(link, pageIndex([a, c, link]), [])).toEqual([{ x: 100, y: 40 }, { x: 400, y: 40 }]);
  });

  it("treats route straight like an absent route", () => {
    const link = arrow({ id: "a" }, { id: "c" }, "straight");
    expect(routeArrow(link, pageIndex([a, c, link]), [])).toHaveLength(2);
  });

  it("returns an empty line when an end is missing", () => {
    const link = arrow({ id: "a" }, { id: "gone" }, "elbow");
    expect(routeArrow(link, pageIndex([a, link]), [])).toEqual([]);
  });

  it("follows the elements when they move", () => {
    const link = arrow({ id: "a" }, { id: "c" });
    const moved = sticky("c", 400, 600);
    const before = routeArrow(link, pageIndex([a, c, link]), []);
    const after = routeArrow(link, pageIndex([a, moved, link]), []);
    expect(after[1]).not.toEqual(before[1]);
    expect(after[1]!.y).toBeGreaterThan(300);
  });
});

describe("routeArrow: elbow", () => {
  it("uses a straight line when nothing is in the way", () => {
    const a = sticky("a", 0, 0);
    const c = sticky("c", 400, 0);
    const link = arrow({ id: "a", side: "right" }, { id: "c", side: "left" }, "elbow");
    expect(routeArrow(link, pageIndex([a, c, link]), [box(a), box(c)])).toEqual([{ x: 100, y: 40 }, { x: 400, y: 40 }]);
  });

  it("uses right angles to reach an element that is lower", () => {
    const a = sticky("a", 0, 0);
    const c = sticky("c", 400, 300);
    const link = arrow({ id: "a", side: "right" }, { id: "c", side: "left" }, "elbow");
    const path = routeArrow(link, pageIndex([a, c, link]), []);
    expect(orthogonal(path)).toBe(true);
    expect(path[0]).toEqual({ x: 100, y: 40 });
    expect(path.at(-1)).toEqual({ x: 400, y: 340 });
    expect(bends(path)).toBeLessThanOrEqual(2);
  });

  it("goes around an element that blocks the straight line", () => {
    const a = sticky("a", 0, 0);
    const c = sticky("c", 400, 0);
    const wall = sticky("w", 180, -20, 100, 120);
    const link = arrow({ id: "a", side: "right" }, { id: "c", side: "left" }, "elbow");
    const path = routeArrow(link, pageIndex([a, c, wall, link]), [box(a), box(c), box(wall)]);
    expect(orthogonal(path)).toBe(true);
    expect(bends(path)).toBeLessThanOrEqual(4);
    expect(crosses(path, [box(wall)])).toBe(false);
    expect(crosses(path, [grow(box(wall))])).toBe(false);
    expect(path[0]).toEqual({ x: 100, y: 40 });
    expect(path.at(-1)).toEqual({ x: 400, y: 40 });
  });

  it("goes around a wall that is as tall as the page area", () => {
    const a = sticky("a", 0, 200);
    const c = sticky("c", 600, 200);
    const walls = [sticky("w1", 250, 0, 60, 330), sticky("w2", 330, 150, 60, 400)];
    const link = arrow({ id: "a", side: "right" }, { id: "c", side: "left" }, "elbow");
    const obstacles = [a, c, ...walls].map(box);
    const path = routeArrow(link, pageIndex([a, c, ...walls, link]), obstacles);
    expect(bends(path)).toBeLessThanOrEqual(4);
    expect(crosses(path, walls.map((w) => grow(box(w))))).toBe(false);
  });

  it("makes a U around two tops", () => {
    const a = sticky("a", 0, 0);
    const c = sticky("c", 300, 0);
    const link = arrow({ id: "a", side: "top" }, { id: "c", side: "top" }, "elbow");
    const path = routeArrow(link, pageIndex([a, c, link]), []);
    expect(orthogonal(path)).toBe(true);
    expect(bends(path)).toBe(2);
    expect(Math.min(...path.map((p) => p.y))).toBeLessThanOrEqual(-16);
  });

  it("does not treat the end elements as obstacles", () => {
    const a = sticky("a", 0, 0);
    const c = sticky("c", 400, 0);
    const link = arrow({ id: "a", side: "right" }, { id: "c", side: "left" }, "elbow");
    expect(routeArrow(link, pageIndex([a, c, link]), [box(a), box(c)])).toHaveLength(2);
  });

  it("picks the shortest clear path", () => {
    const a = sticky("a", 0, 0);
    const c = sticky("c", 400, 0);
    const wall = sticky("w", 180, -20, 100, 120);
    const link = arrow({ id: "a", side: "right" }, { id: "c", side: "left" }, "elbow");
    const path = routeArrow(link, pageIndex([a, c, wall, link]), [box(wall)]);
    const length = path.reduce((sum, p, i) => (i === 0 ? 0 : sum + Math.abs(p.x - path[i - 1]!.x) + Math.abs(p.y - path[i - 1]!.y)), 0);
    expect(length).toBeLessThan(300 + 2 * 120);
  });

  it("falls back to a simple path when no clear path exists", () => {
    const a = sticky("a", 0, 0);
    const c = sticky("c", 400, 0);
    const hug = sticky("h", 104, -200, 40, 480);
    const link = arrow({ id: "a", side: "right" }, { id: "c", side: "left" }, "elbow");
    const path = routeArrow(link, pageIndex([a, c, hug, link]), [box(hug)]);
    expect(path.length).toBeGreaterThanOrEqual(2);
    expect(bends(path)).toBeLessThanOrEqual(4);
    expect(orthogonal(path)).toBe(true);
    expect(path[0]).toEqual({ x: 100, y: 40 });
    expect(path.at(-1)).toEqual({ x: 400, y: 40 });
  });

  it("routes between free points", () => {
    const wall: WhiteboardElement = sticky("w", 40, 0, 20, 200);
    const link = arrow({ x: 0, y: 100 }, { x: 100, y: 100 }, "elbow");
    const path = routeArrow(link, pageIndex([wall, link]), [box(wall)]);
    expect(orthogonal(path)).toBe(true);
    expect(crosses(path, [grow(box(wall))])).toBe(false);
    expect(bends(path)).toBeLessThanOrEqual(4);
  });
});

describe("route budget and obstacle index", () => {
  it("returns only the obstacles near the arrow", () => {
    const a = sticky("a", 0, 0);
    const c = sticky("c", 400, 0);
    const near = sticky("n", 200, 0);
    const far = sticky("f", 50_000, 50_000);
    const link = arrow({ id: "a" }, { id: "c" }, "elbow");
    const found = new ObstacleIndex([box(near), box(far)]).near(link, pageIndex([a, c, link]));
    expect(found).toEqual([box(near)]);
  });

  it("draws elbow arrows straight once the budget is used up", () => {
    const a = sticky("a", 0, 0);
    const c = sticky("c", 400, 300);
    const link = arrow({ id: "a", side: "right" }, { id: "c", side: "left" }, "elbow");
    const byId = pageIndex([a, c, link]);
    const budget = { elbows: 2 };
    expect(routeArrow(link, byId, [], budget).length).toBeGreaterThan(2);
    expect(routeArrow(link, byId, [], budget).length).toBeGreaterThan(2);
    expect(budget.elbows).toBe(0);
    expect(routeArrow(link, byId, [], budget)).toHaveLength(2);
    expect(newRouteBudget().elbows).toBe(ROUTE_BUDGET);
  });
});
