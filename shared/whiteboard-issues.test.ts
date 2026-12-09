import { describe, expect, it } from "vitest";

import { boardIssues } from "./whiteboard-issues.ts";
import { newRouteBudget } from "./whiteboard-route.ts";
import type { WhiteboardArrow, WhiteboardElement, WhiteboardShape, WhiteboardSticky } from "./whiteboard.ts";

const base = { page: "p1", z: "a", rev: 1, by: { kind: "person", id: "u" }, updatedAt: 0 } as const;
const sticky = (id: string, x: number, y: number, w = 100, h = 100, text = "", extra: Partial<WhiteboardSticky> = {}): WhiteboardSticky =>
  ({ ...base, id, type: "sticky", x, y, w, h, text, color: "yellow", ...extra });
const shape = (id: string, x: number, y: number, w = 100, h = 100, text = ""): WhiteboardShape =>
  ({ ...base, id, type: "shape", kind: "rect", x, y, w, h, text });
const arrow = (id: string, from: WhiteboardArrow["from"], to: WhiteboardArrow["to"], route?: WhiteboardArrow["route"]): WhiteboardArrow =>
  ({ ...base, id, type: "arrow", from, to, route });
const frame = (id: string, x: number, y: number, w: number, h: number): WhiteboardElement => ({ ...base, id, type: "frame", x, y, w, h, title: id });

describe("boardIssues: text_overflow", () => {
  it("flags text that needs more height than the box", () => {
    const long = "word ".repeat(60);
    const { issues } = boardIssues([sticky("s1", 0, 0, 100, 60, long)]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: "text_overflow", ids: ["s1"] });
    expect(issues[0]!.message).toContain("s1");
  });

  it("accepts text that fits, and empty text", () => {
    expect(boardIssues([sticky("s1", 0, 0, 200, 100, "short"), sticky("s2", 300, 0, 100, 40, "")]).issues).toEqual([]);
  });

  it("allows 10% over", () => {
    const need = 2 * 16 * 1.35 + 24;
    const text = "a\nb";
    expect(boardIssues([sticky("s1", 0, 0, 300, need / 1.08, text)]).issues).toEqual([]);
    expect(boardIssues([sticky("s2", 0, 0, 300, need / 1.2, text)]).issues).toHaveLength(1);
  });

  it("checks shapes with their text size and a word that is too wide", () => {
    expect(boardIssues([{ ...shape("h1", 0, 0, 100, 100, "x"), size: "xl" } as WhiteboardShape]).issues).toEqual([]);
    expect(boardIssues([{ ...shape("h2", 0, 0, 100, 60, "a b c d e f g h i j k l"), size: "xl" } as WhiteboardShape]).issues[0]?.kind).toBe("text_overflow");
    expect(boardIssues([shape("h3", 0, 0, 80, 400, "Supercalifragilisticexpialidocious")]).issues[0]?.kind).toBe("text_overflow");
  });

  it("grows severity with the size of the problem", () => {
    const text = "word ".repeat(10);
    const a = boardIssues([sticky("a", 0, 0, 100, 200, text)]).issues[0]!.severity;
    const b = boardIssues([sticky("b", 0, 0, 100, 100, text)]).issues[0]!.severity;
    expect(b).toBeGreaterThan(a);
  });
});

describe("boardIssues: overlap", () => {
  it("flags two elements that overlap by more than 10% of the smaller one", () => {
    const { issues } = boardIssues([sticky("a", 0, 0), sticky("b", 50, 0)]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: "overlap", ids: ["a", "b"] });
    expect(issues[0]!.message).toContain("a");
    expect(issues[0]!.message).toContain("b");
  });

  it("ignores a small overlap and neighbours", () => {
    expect(boardIssues([sticky("a", 0, 0), sticky("b", 95, 0)]).issues).toEqual([]);
    expect(boardIssues([sticky("a", 0, 0), sticky("b", 100, 0)]).issues).toEqual([]);
  });

  it("skips pairs in the same group", () => {
    expect(boardIssues([sticky("a", 0, 0, 100, 100, "", { group: "g" }), sticky("b", 50, 0, 100, 100, "", { group: "g" })]).issues).toEqual([]);
    expect(boardIssues([sticky("a", 0, 0, 100, 100, "", { group: "g" }), sticky("b", 50, 0, 100, 100, "", { group: "h" })]).issues).toHaveLength(1);
  });

  it("checks text, image and table, and ignores frames, arrows and strokes", () => {
    const text: WhiteboardElement = { ...base, id: "t", type: "text", x: 10, y: 10, w: 100, text: "hello" };
    const image: WhiteboardElement = { ...base, id: "i", type: "image", x: 0, y: 0, w: 100, h: 100, alt: "pic", attachment: "a.png" };
    const table: WhiteboardElement = { ...base, id: "tb", type: "table", x: 0, y: 0, w: 100, rows: [["a"]] };
    expect(boardIssues([text, image]).issues[0]?.ids).toEqual(["i", "t"]);
    expect(boardIssues([table, image]).issues).toHaveLength(1);
    expect(boardIssues([frame("f", 0, 0, 500, 500), sticky("a", 0, 0)]).issues).toEqual([]);
    const stroke: WhiteboardElement = { ...base, id: "k", type: "stroke", x: 0, y: 0, points: [0, 0, 80, 80], color: "ink", width: 4 };
    expect(boardIssues([stroke, sticky("a", 0, 0)]).issues).toEqual([]);
  });

  it("grows severity with the overlap", () => {
    const small = boardIssues([sticky("a", 0, 0), sticky("b", 80, 0)]).issues[0]!.severity;
    const large = boardIssues([sticky("a", 0, 0), sticky("b", 20, 0)]).issues[0]!.severity;
    expect(large).toBeGreaterThan(small);
  });
});

describe("boardIssues: arrow_crosses", () => {
  it("flags a straight arrow that runs through another element", () => {
    const page = [sticky("a", 0, 0), sticky("mid", 200, 0), sticky("c", 400, 0), arrow("e", { id: "a", side: "right" }, { id: "c", side: "left" })];
    const { issues } = boardIssues(page);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: "arrow_crosses", ids: ["e", "mid"] });
  });

  it("does not flag the ends of the arrow or a clear arrow", () => {
    expect(boardIssues([sticky("a", 0, 0), sticky("c", 400, 0), arrow("e", { id: "a" }, { id: "c" })]).issues).toEqual([]);
    expect(boardIssues([sticky("a", 0, 0), sticky("c", 400, 400), sticky("far", 0, 800), arrow("e", { id: "a" }, { id: "c" })]).issues).toEqual([]);
  });

  it("does not flag an elbow arrow that goes around", () => {
    const page = [sticky("a", 0, 0), sticky("mid", 200, -20, 100, 140), sticky("c", 400, 0), arrow("e", { id: "a", side: "right" }, { id: "c", side: "left" }, "elbow")];
    expect(boardIssues(page).issues).toEqual([]);
  });
});

describe("boardIssues: outside_frame", () => {
  it("flags an element that is partly in a frame", () => {
    const { issues } = boardIssues([frame("f", 0, 0, 300, 300), sticky("a", 250, 100, 100, 100)]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: "outside_frame", ids: ["a", "f"] });
  });

  it("accepts elements fully in or fully out", () => {
    expect(boardIssues([frame("f", 0, 0, 300, 300), sticky("a", 100, 100), sticky("b", 600, 600)]).issues).toEqual([]);
  });
});

describe("boardIssues: order and limit", () => {
  const pageOfOverlaps = () => {
    const page: WhiteboardElement[] = [];
    for (let i = 0; i < 8; i += 1) page.push(sticky(`a${i}`, i * 1000, 0), sticky(`b${i}`, i * 1000 + 10 * (i + 1), 0));
    return page;
  };

  it("limits to 5 and counts the rest", () => {
    const { issues, more } = boardIssues(pageOfOverlaps());
    expect(issues).toHaveLength(5);
    expect(more).toBe(3);
  });

  it("sorts the worst first", () => {
    const { issues } = boardIssues(pageOfOverlaps(), { limit: 8 });
    const severities = issues.map((issue) => issue.severity);
    expect(severities).toEqual([...severities].sort((x, y) => y - x));
    expect(issues[0]!.ids).toEqual(["a0", "b0"]);
  });

  it("puts issues that touch the focus first", () => {
    const { issues } = boardIssues(pageOfOverlaps(), { focus: new Set(["b7"]) });
    expect(issues[0]!.ids).toContain("b7");
    expect(issues).toHaveLength(5);
  });

  it("honours a limit", () => {
    expect(boardIssues(pageOfOverlaps(), { limit: 2 })).toMatchObject({ more: 6 });
    expect(boardIssues([sticky("a", 0, 0)])).toEqual({ issues: [], more: 0 });
  });
});

describe("boardIssues: bounded work", () => {
  it("checks a 4,000-element page with 1,000 elbow arrows within the route budget", () => {
    const page: WhiteboardElement[] = [];
    for (let i = 0; i < 3_000; i += 1) page.push(sticky(`s${i}`, (i % 60) * 300, Math.floor(i / 60) * 200, 100, 100));
    for (let i = 0; i < 1_000; i += 1) page.push(arrow(`e${i}`, { id: `s${i}`, side: "bottom" }, { id: `s${i + 61}`, side: "top" }, "elbow"));
    const budget = newRouteBudget();
    const { issues, more } = boardIssues(page, { routeBudget: budget });
    expect(budget.elbows).toBe(0);
    expect(issues.length + more).toBeGreaterThanOrEqual(0);
  });
});
