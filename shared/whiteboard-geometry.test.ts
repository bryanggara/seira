import { describe, expect, it } from "vitest";

import {
  anchorPoint, elementBounds, pageIndex, resolveArrow, resolveEnd, SpatialGrid, tableLayout, textHeight, textLines, textWidth,
  WHITEBOARD_LINE_HEIGHT, WHITEBOARD_PADDING, WHITEBOARD_TEXT_PX,
} from "./whiteboard-geometry.ts";
import type { WhiteboardArrow, WhiteboardElement, WhiteboardSticky, WhiteboardTable } from "./whiteboard.ts";

const base = { page: "p1", z: "a", rev: 1, by: { kind: "person", id: "u" }, updatedAt: 0 } as const;
const sticky = (id: string, x: number, y: number, w = 100, h = 80, text = ""): WhiteboardSticky =>
  ({ ...base, id, type: "sticky", x, y, w, h, text, color: "yellow" });
const arrow = (id: string, from: WhiteboardArrow["from"], to: WhiteboardArrow["to"]): WhiteboardArrow => ({ ...base, id, type: "arrow", from, to });

describe("constants", () => {
  it("holds the text sizes", () => {
    expect(WHITEBOARD_TEXT_PX).toEqual({ s: 14, m: 16, l: 24, xl: 40 });
    expect(WHITEBOARD_LINE_HEIGHT).toBe(1.35);
    expect(WHITEBOARD_PADDING).toBe(12);
  });
});

describe("textLines", () => {
  it("keeps short text on one line", () => {
    expect(textLines("Hello world", "m", 400)).toEqual(["Hello world"]);
  });

  it("wraps at word borders", () => {
    const lines = textLines("one two three four five six seven eight nine ten", "m", 120);
    expect(lines.length).toBeGreaterThan(2);
    expect(lines.join(" ")).toBe("one two three four five six seven eight nine ten");
    for (const line of lines) expect(textWidth(line, 16)).toBeLessThanOrEqual(120);
  });

  it("breaks a word longer than the width", () => {
    const lines = textLines("abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz", "m", 100);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join("")).toBe("abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz");
    for (const line of lines) expect(textWidth(line, 16)).toBeLessThanOrEqual(100);
  });

  it("starts a new line at a newline and keeps empty lines", () => {
    expect(textLines("a\n\nb", "m", 400)).toEqual(["a", "", "b"]);
  });

  it("returns one empty line for empty text", () => {
    expect(textLines("", "m", 400)).toEqual([""]);
  });

  it("wraps more for bigger text", () => {
    const text = "the quick brown fox jumps over the lazy dog";
    expect(textLines(text, "xl", 300).length).toBeGreaterThan(textLines(text, "s", 300).length);
  });
});

describe("textHeight", () => {
  it("is lines times size times line height", () => {
    expect(textHeight("a\nb\nc", "m", 400)).toBeCloseTo(3 * 16 * 1.35);
  });
});

describe("elementBounds", () => {
  it("returns the box of a sticky", () => {
    expect(elementBounds(sticky("s", 1, 2, 30, 40))).toEqual({ x: 1, y: 2, w: 30, h: 40 });
  });

  it("takes the height of text from its lines", () => {
    const text: WhiteboardElement = { ...base, id: "t", type: "text", x: 10, y: 20, w: 200, text: "a\nb", size: "l" };
    const box = elementBounds(text);
    expect(box).toEqual({ x: 10, y: 20, w: 200, h: 2 * 24 * 1.35 });
  });

  it("takes the height of a table from its rows", () => {
    const table: WhiteboardTable = { ...base, id: "tb", type: "table", x: 0, y: 0, w: 300, rows: [["a", "b"], ["c", "d"], ["e", "f"]] };
    expect(elementBounds(table).h).toBe(tableLayout(table).height);
    expect(elementBounds(table).h).toBe(3 * 36);
    const tall: WhiteboardTable = { ...table, rows: [["a", "a very long cell with many words that wrap over several lines in a narrow column"], ["c", "d"]], w: 160 };
    expect(elementBounds(tall).h).toBeGreaterThan(2 * 36);
  });

  it("covers a stroke with its width", () => {
    const stroke: WhiteboardElement = { ...base, id: "k", type: "stroke", x: 100, y: 100, points: [0, 0, 50, 20], color: "ink", width: 4 };
    expect(elementBounds(stroke)).toEqual({ x: 98, y: 98, w: 54, h: 24 });
  });

  it("covers the resolved ends of an arrow", () => {
    const a = sticky("a", 0, 0);
    const b = sticky("b", 300, 0);
    const link = arrow("e", { id: "a", side: "right" }, { id: "b", side: "left" });
    const byId = pageIndex([a, b, link]);
    expect(elementBounds(link, byId)).toEqual({ x: 100, y: 40, w: 200, h: 0 });
  });
});

describe("anchorPoint", () => {
  const box = { x: 10, y: 20, w: 100, h: 60 };
  it("gives the middle of each side", () => {
    expect(anchorPoint(box, "top")).toEqual({ x: 60, y: 20 });
    expect(anchorPoint(box, "bottom")).toEqual({ x: 60, y: 80 });
    expect(anchorPoint(box, "left")).toEqual({ x: 10, y: 50 });
    expect(anchorPoint(box, "right")).toEqual({ x: 110, y: 50 });
  });
});

describe("resolveEnd", () => {
  const a = sticky("a", 0, 0);
  const byId = pageIndex([a]);

  it("uses the named side", () => {
    expect(resolveEnd({ id: "a", side: "top" }, byId)).toMatchObject({ x: 50, y: 0, side: "top" });
  });

  it("picks the side that faces the other end", () => {
    expect(resolveEnd({ id: "a" }, byId, { x: 500, y: 40 })?.side).toBe("right");
    expect(resolveEnd({ id: "a" }, byId, { x: -500, y: 40 })?.side).toBe("left");
    expect(resolveEnd({ id: "a" }, byId, { x: 50, y: 500 })?.side).toBe("bottom");
    expect(resolveEnd({ id: "a" }, byId, { x: 50, y: -500 })?.side).toBe("top");
  });

  it("returns a free point as it is", () => {
    expect(resolveEnd({ x: 7, y: 9 }, byId)).toEqual({ x: 7, y: 9 });
  });

  it("returns null for a missing element or an arrow", () => {
    expect(resolveEnd({ id: "zz" }, byId)).toBeNull();
    const link = arrow("e", { id: "a" }, { x: 0, y: 0 });
    expect(resolveEnd({ id: "e" }, pageIndex([a, link]))).toBeNull();
  });
});

describe("arrows follow the elements they are attached to", () => {
  it("keeps both ends attached when an element moves", () => {
    const link = arrow("e", { id: "a" }, { id: "b" });
    const before = resolveArrow(link, pageIndex([sticky("a", 0, 0), sticky("b", 400, 0), link]))!;
    expect(before.from).toMatchObject({ x: 100, y: 40, side: "right" });
    expect(before.to).toMatchObject({ x: 400, y: 40, side: "left" });

    const after = resolveArrow(link, pageIndex([sticky("a", 0, 0), sticky("b", 400, 500), link]))!;
    expect(after.to.box).toEqual({ x: 400, y: 500, w: 100, h: 80 });
    expect(after.to.y).toBeGreaterThan(before.to.y);
    expect(after.from.box).toEqual({ x: 0, y: 0, w: 100, h: 80 });
    expect(after.from.side).toBe("bottom");
  });

  it("returns null when an end element is gone", () => {
    const link = arrow("e", { id: "a" }, { id: "b" });
    expect(resolveArrow(link, pageIndex([sticky("a", 0, 0), link]))).toBeNull();
  });
});

describe("SpatialGrid", () => {
  it("finds boxes in the same area", () => {
    const grid = new SpatialGrid(100);
    grid.insert("a", { x: 0, y: 0, w: 50, h: 50 });
    grid.insert("b", { x: 1000, y: 1000, w: 50, h: 50 });
    grid.insert("c", { x: 40, y: 40, w: 50, h: 50 });
    expect([...grid.query({ x: 0, y: 0, w: 60, h: 60 })].sort()).toEqual(["a", "c"]);
    expect([...grid.query({ x: 990, y: 990, w: 100, h: 100 })]).toEqual(["b"]);
  });

  it("finds a box that spans many cells and negative coordinates", () => {
    const grid = new SpatialGrid(100);
    grid.insert("big", { x: -500, y: -500, w: 1000, h: 1000 });
    expect([...grid.query({ x: -450, y: 300, w: 10, h: 10 })]).toEqual(["big"]);
  });

  it("removes and replaces boxes", () => {
    const grid = new SpatialGrid();
    grid.insert("a", { x: 0, y: 0, w: 10, h: 10 });
    grid.insert("a", { x: 5000, y: 5000, w: 10, h: 10 });
    expect(grid.query({ x: 0, y: 0, w: 20, h: 20 }).size).toBe(0);
    expect(grid.query({ x: 5000, y: 5000, w: 20, h: 20 }).size).toBe(1);
    grid.remove("a");
    expect(grid.query({ x: 5000, y: 5000, w: 20, h: 20 }).size).toBe(0);
    grid.remove("missing");
  });

  it("ignores boxes that share a cell but do not touch", () => {
    const grid = new SpatialGrid(512);
    grid.insert("a", { x: 0, y: 0, w: 10, h: 10 });
    expect(grid.query({ x: 100, y: 100, w: 10, h: 10 }).size).toBe(0);
  });

  it("does not keep a box with a non-finite number, and answers an empty set for a non-finite query", () => {
    const grid = new SpatialGrid(100);
    grid.insert("nan", { x: Number.NaN, y: 0, w: 10, h: 10 });
    grid.insert("inf", { x: 0, y: 0, w: Number.POSITIVE_INFINITY, h: 10 });
    grid.insert("ok", { x: 0, y: 0, w: 10, h: 10 });
    expect([...grid.query({ x: 0, y: 0, w: 10, h: 10 })]).toEqual(["ok"]);
    expect(grid.query({ x: Number.NaN, y: 0, w: 1, h: 1 }).size).toBe(0);
    expect(grid.query({ x: 0, y: 0, w: Number.POSITIVE_INFINITY, h: 1 }).size).toBe(0);
  });

  it("keeps a huge box in one bucket that every query checks", () => {
    const grid = new SpatialGrid(10);
    grid.insert("huge", { x: -1e9, y: -1e9, w: 2e9, h: 2e9 });
    grid.insert("small", { x: 5, y: 5, w: 1, h: 1 });
    expect([...grid.query({ x: 0, y: 0, w: 20, h: 20 })].sort()).toEqual(["huge", "small"]);
    expect([...grid.query({ x: 5e8, y: 5e8, w: 1, h: 1 })]).toEqual(["huge"]);
    expect([...grid.query({ x: -1e9, y: -1e9, w: 2e9, h: 2e9 })].sort()).toEqual(["huge", "small"]);
    grid.remove("huge");
    expect(grid.query({ x: 0, y: 0, w: 20, h: 20 }).size).toBe(1);
  });
});
