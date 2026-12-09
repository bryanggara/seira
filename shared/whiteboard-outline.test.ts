import { describe, expect, it } from "vitest";

import { outlineBoard } from "./whiteboard-outline.ts";
import type { WhiteboardArrow, WhiteboardElement, WhiteboardSticky, WhiteboardSummary } from "./whiteboard.ts";

const base = { page: "p1", z: "a", rev: 1, by: { kind: "person", id: "u" }, updatedAt: 0 } as const;
const board: WhiteboardSummary = {
  id: "b1", threadId: "t1", title: "Plan", pages: [{ id: "p1", name: "Main", at: 0 }, { id: "p2", name: "Other", at: 1 }],
  seq: 7, elementCount: 0, createdBy: { kind: "person", id: "u" }, createdAt: 0, updatedAt: 0,
};
const sticky = (id: string, x: number, y: number, text = "", extra: Partial<WhiteboardSticky> = {}): WhiteboardSticky =>
  ({ ...base, id, type: "sticky", x, y, w: 100, h: 80, text, color: "yellow", ...extra });
const frame = (id: string, x: number, y: number, w: number, h: number, title = id): WhiteboardElement => ({ ...base, id, type: "frame", x, y, w, h, title });

function many(count: number): WhiteboardElement[] {
  return Array.from({ length: count }, (_, i) => sticky(`s${String(i).padStart(4, "0")}`, (i % 20) * 120, Math.floor(i / 20) * 100, `note ${i}`));
}

describe("outlineBoard: header and lines", () => {
  it("starts with the title, page name, seq and element count", () => {
    const { text } = outlineBoard(board, [sticky("a", 0, 0)]);
    expect(text.split("\n")[0]).toBe('Board "Plan" | page "Main" | seq 7 | 1 elements');
  });

  it("names the page of the elements", () => {
    const { text } = outlineBoard(board, [{ ...sticky("a", 0, 0), page: "p2" }]);
    expect(text.split("\n")[0]).toContain('page "Other"');
  });

  it("writes one line per element with id, type, position, size, colour and text", () => {
    const { text, lines } = outlineBoard(board, [sticky("a", 10, 20, "Hello", { locked: true, hint: "idea" })]);
    expect(lines).toBe(2);
    expect(text.split("\n")[1]).toBe('a sticky @10,20 100x80 yellow "Hello" locked hint "idea"');
  });

  it("writes the kind of a shape, arrow ends, label, and a table", () => {
    const shape: WhiteboardElement = { ...base, id: "sh", type: "shape", kind: "database", x: 0, y: 200, w: 50, h: 50, fill: "blue", text: "DB" };
    const arrow: WhiteboardArrow = { ...base, id: "ar", type: "arrow", from: { id: "a", side: "right" }, to: { id: "sh", side: "left" }, label: "reads" };
    const table: WhiteboardElement = { ...base, id: "tb", type: "table", x: 400, y: 0, w: 200, rows: [["Name", "Age"], ["Ann", "3"]] };
    const out = outlineBoard(board, [sticky("a", 0, 0), shape, arrow, table]).text.split("\n");
    expect(out.find((line) => line.startsWith("sh "))).toBe('sh shape/database @0,200 50x50 blue "DB"');
    expect(out.find((line) => line.startsWith("ar "))).toContain('a:right -> sh:left label "reads"');
    expect(out.find((line) => line.startsWith("tb "))).toContain('rows=2 "Name | Age"');
  });

  it("writes an arrow end without a side, and a free end", () => {
    const arrow: WhiteboardArrow = { ...base, id: "ar", type: "arrow", from: { id: "a" }, to: { x: 5.4, y: 9.6 } };
    expect(outlineBoard(board, [sticky("a", 0, 0), arrow]).text).toContain("a -> (5,10)");
  });

  it("cuts text to 80 characters with an ellipsis and keeps one line", () => {
    const line = outlineBoard(board, [sticky("a", 0, 0, `${"x".repeat(200)}\nsecond line`)]).text.split("\n")[1]!;
    const quoted = JSON.parse(line.slice(line.indexOf('"'), line.lastIndexOf('"') + 1)) as string;
    expect([...quoted]).toHaveLength(80);
    expect(quoted.endsWith("…")).toBe(true);
    expect(outlineBoard(board, [sticky("a", 0, 0, "line one\nline two")]).text.split("\n")).toHaveLength(2);
  });

  it("orders elements by row and then by x", () => {
    const page = [sticky("c", 300, 5), sticky("a", 0, 0), sticky("d", 0, 200), sticky("b", 150, 20)];
    const ids = outlineBoard(board, page).text.split("\n").slice(1).map((line) => line.split(" ")[0]);
    expect(ids).toEqual(["a", "b", "c", "d"]);
  });

  it("writes an empty page", () => {
    expect(outlineBoard(board, [])).toEqual({ text: 'Board "Plan" | page "Main" | seq 7 | 0 elements', lines: 1 });
  });
});

describe("outlineBoard: limits and cursor", () => {
  it("stops at 300 lines and gives a cursor that continues", () => {
    const page = many(301);
    const first = outlineBoard(board, page);
    expect(first.lines).toBe(300);
    expect(first.cursor).toBe("299");
    const second = outlineBoard(board, page, { cursor: first.cursor });
    expect(second.lines).toBe(3);
    expect(second.cursor).toBeUndefined();
    expect(first.text.split("\n").slice(1).concat(second.text.split("\n").slice(1))).toHaveLength(301);
  });

  it("covers every element across all parts", () => {
    const page = many(250);
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let part = 0; part < 20; part += 1) {
      const out = outlineBoard(board, page, { cursor, maxLines: 41 });
      for (const line of out.text.split("\n").slice(1)) seen.add(line.split(" ")[0]!);
      cursor = out.cursor;
      if (!cursor) break;
    }
    expect(seen.size).toBe(250);
  });

  it("stays under 24,000 bytes", () => {
    const page = many(299).map((el) => ({ ...el, text: "é".repeat(200) }) as WhiteboardElement);
    const out = outlineBoard(board, page, { maxLines: 1_000 });
    expect(new TextEncoder().encode(out.text).length).toBeLessThanOrEqual(24_000);
    expect(out.cursor).toBeDefined();
  });

  it("honours a small byte budget but always makes progress", () => {
    const out = outlineBoard(board, many(10), { maxBytes: 10 });
    expect(out.lines).toBe(2);
    expect(out.cursor).toBe("1");
  });

  it("ignores a bad cursor", () => {
    expect(outlineBoard(board, many(3), { cursor: "junk" }).lines).toBe(4);
    expect(outlineBoard(board, many(3), { cursor: "99" }).lines).toBe(4);
  });
});

describe("outlineBoard: frames", () => {
  const page = (): WhiteboardElement[] => [
    frame("f1", 0, 0, 1_000, 500, "Left"), frame("f2", 3_000, 0, 1_000, 500, "Right"),
    ...many(300).map((el, i) => (i < 200 ? { ...el, x: 100 + (i % 10) * 20, y: 50 + Math.floor(i / 10) * 5 } : { ...el, x: 3_100 + (i % 10) * 20, y: 50 + Math.floor(i / 10) * 5 })),
  ];

  it("lists the frames before any element when the page has more than 300 elements", () => {
    const out = outlineBoard(board, page());
    const lines = out.text.split("\n");
    expect(lines[0]).toContain("302 elements");
    expect(lines[1]).toBe('frame f1 "Left" 200 elements @0,0 1000x500');
    expect(lines[2]).toBe('frame f2 "Right" 100 elements @3000,0 1000x500');
    expect(lines[3]).toContain("sticky");
    expect(out.cursor).toBeDefined();
  });

  it("lists only the elements inside the frame when a frame is given", () => {
    const out = outlineBoard(board, page(), { frame: "f2" });
    const lines = out.text.split("\n").slice(1);
    expect(lines).toHaveLength(100);
    expect(lines.every((line) => line.includes("sticky"))).toBe(true);
    expect(out.cursor).toBeUndefined();
  });

  it("lists frames as plain lines on a short page", () => {
    const out = outlineBoard(board, [frame("f1", 0, 0, 500, 500, "Zone"), sticky("a", 10, 10)]);
    const lines = out.text.split("\n");
    expect(lines[1]).toBe('f1 frame @0,0 500x500 "Zone"');
    expect(lines).toHaveLength(3);
  });

  it("says so when the frame does not exist", () => {
    expect(outlineBoard(board, [sticky("a", 0, 0)], { frame: "nope" }).text).toContain('No frame "nope"');
  });
});
