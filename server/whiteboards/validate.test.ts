import { describe, expect, it } from "vitest";

import { WHITEBOARD_LIMITS, type WhiteboardAuthor, type WhiteboardElement } from "../../shared/whiteboard.ts";
import { applyWrite, parseWrite, type WriteBoard } from "./validate.ts";

const BOT: WhiteboardAuthor = { kind: "bot", id: "bot-1" };
const PERSON: WhiteboardAuthor = { kind: "person", id: "p_rama" };
const NOW = 1_800_000_000_000;

const sticky = (id: string, x = 0, y = 0, extra: Record<string, unknown> = {}): WhiteboardElement =>
  ({ id, page: "p1", z: "a1", rev: 1, by: PERSON, updatedAt: 1, type: "sticky", x, y, w: 100, h: 80, text: "hi", color: "yellow", ...extra }) as WhiteboardElement;
const arrow = (id: string, from: string, to: string, extra: Record<string, unknown> = {}): WhiteboardElement =>
  ({ id, page: "p1", z: "a2", rev: 1, by: PERSON, updatedAt: 1, type: "arrow", from: { id: from }, to: { id: to }, ...extra }) as WhiteboardElement;

function board(elements: WhiteboardElement[] = [], pages = ["p1"]): WriteBoard {
  const counts = new Map<string, number>();
  for (const el of elements) counts.set(el.page, (counts.get(el.page) ?? 0) + 1);
  const highest = elements.reduce((top, el) => Math.max(top, /^e(\d+)$/.test(el.id) ? Number(el.id.slice(1)) : 0), 0);
  return {
    elements: new Map(elements.map((el) => [el.id, el])),
    pages: pages.map((id) => ({ id, name: id, at: 1 })),
    pageCounts: counts,
    total: elements.length,
    nextE: highest + 1,
  };
}

const run = (ops: unknown[], state = board(), actor: WhiteboardAuthor = BOT, extra: { layout?: unknown; busy?: (id: string) => boolean; attachmentOk?: (name: string) => boolean } = {}) =>
  applyWrite({ ops, ...(extra.layout ? { layout: extra.layout } : {}) }, state, { actor, now: NOW, ...(extra.busy ? { busy: extra.busy } : {}), ...(extra.attachmentOk ? { attachmentOk: extra.attachmentOk } : {}) });
const add = (element: Record<string, unknown>, near?: unknown) => ({ op: "add", element, ...(near ? { near } : {}) });
const stickyInput = (extra: Record<string, unknown> = {}) => ({ type: "sticky", x: 10, y: 20, w: 100, h: 80, text: "note", color: "blue", ...extra });
const refusedOf = (check: ReturnType<typeof run>) => (check.ok ? [] : check.refused);
const codes = (check: ReturnType<typeof run>) => refusedOf(check).map((one) => one.code);

describe("a write is checked op by op", () => {
  it("adds an element with a rev of 1, the bot as author and a z above the page", () => {
    const check = run([add(stickyInput({ id: "n1" }))], board([sticky("a", 500, 500, { z: "a5" })]));
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    const [el] = check.applied.upserts;
    expect(el).toMatchObject({ id: "n1", page: "p1", rev: 1, by: BOT, updatedAt: NOW, type: "sticky" });
    expect(el!.z > "a5").toBe(true);
    expect(check.applied.added).toEqual(["n1"]);
    expect(check.applied.revs).toEqual({ n1: 1 });
  });

  it("gives an add without an id the next e number, above the highest e number on the board", () => {
    const state = board([sticky("e7"), sticky("note")]);
    const check = run([add(stickyInput()), add(stickyInput({ id: "e20" })), add(stickyInput())], state);
    expect(check.ok && check.applied.added).toEqual(["e8", "e20", "e21"]);
    expect(check.ok && check.applied.nextE).toBe(22);
  });

  it("puts each added element on top of the one before it, and an add without a page on the first page", () => {
    const check = run([add(stickyInput({ id: "a" })), add(stickyInput({ id: "b" }))], board([], ["first", "second"]));
    if (!check.ok) throw new Error(JSON.stringify(check.refused));
    const [a, b] = check.applied.upserts;
    expect(a!.page).toBe("first");
    expect(b!.z > a!.z).toBe(true);
  });

  it("refuses an add on a page that does not exist", () => {
    expect(codes(run([add(stickyInput({ page: "nope" }))]))).toEqual(["whiteboard_page_missing"]);
  });

  it("refuses an id that is already used, also by an earlier op of the same write", () => {
    const state = board([sticky("a")]);
    expect(codes(run([add(stickyInput({ id: "a" }))], state))).toEqual(["whiteboard_duplicate_id"]);
    expect(codes(run([add(stickyInput({ id: "x" })), add(stickyInput({ id: "x" }))]))).toEqual(["whiteboard_duplicate_id"]);
  });

  it("refuses an op on an element that is not there", () => {
    const refused = refusedOf(run([{ op: "update", id: "ghost", set: { text: "x" } }, { op: "delete", id: "ghost" }]));
    expect(refused.map((one) => [one.index, one.code, one.id])).toEqual([[0, "whiteboard_unknown_element", "ghost"], [1, "whiteboard_unknown_element", "ghost"]]);
  });

  it("updates fields, raises the rev by 1 once per write, and removes a field set to null", () => {
    const state = board([sticky("a", 0, 0, { hint: "idea", rev: 4 })]);
    const check = run([{ op: "update", id: "a", set: { x: 50 } }, { op: "update", id: "a", set: { hint: null, text: "ok" } }], state);
    if (!check.ok) throw new Error(JSON.stringify(check.refused));
    const [el] = check.applied.upserts as unknown as Array<Record<string, unknown>>;
    expect(el).toMatchObject({ id: "a", x: 50, text: "ok", rev: 5, by: BOT, updatedAt: NOW });
    expect("hint" in el!).toBe(false);
    expect(check.applied.changed).toEqual(["a"]);
    expect(check.applied.before[0]!.prior).toMatchObject({ rev: 4, x: 0, hint: "idea" });
  });

  it("removes an element and keeps the element as it was", () => {
    const check = run([{ op: "delete", id: "a" }], board([sticky("a")]));
    expect(check.ok && check.applied.removed).toEqual(["a"]);
    expect(check.ok && check.applied.before).toEqual([{ id: "a", prior: expect.objectContaining({ id: "a", rev: 1 }) }]);
  });

  it("drops an element that the same write adds and deletes", () => {
    const check = run([add(stickyInput({ id: "tmp" })), { op: "delete", id: "tmp" }]);
    expect(check.ok && check.applied).toMatchObject({ upserts: [], removed: [], added: [], before: [] });
  });
});

describe("ifRev (AC-02)", () => {
  it("refuses the whole write when one op has an ifRev that is not the stored rev, and returns the stored element", () => {
    const state = board([sticky("a", 0, 0, { rev: 3 }), sticky("b")]);
    const check = run([{ op: "update", id: "b", set: { text: "fine" } }, { op: "update", id: "a", ifRev: 2, set: { text: "stale" } }, { op: "delete", id: "a", ifRev: 1 }], state);
    const refused = refusedOf(check);
    expect(check.ok).toBe(false);
    expect(refused.map((one) => [one.index, one.code])).toEqual([[1, "whiteboard_changed"], [2, "whiteboard_changed"]]);
    expect(refused[0]!.stored).toMatchObject({ id: "a", rev: 3, text: "hi" });
  });

  it("accepts an ifRev that matches", () => {
    expect(run([{ op: "update", id: "a", ifRev: 3, set: { text: "ok" } }], board([sticky("a", 0, 0, { rev: 3 })])).ok).toBe(true);
  });
});

describe("limits (AC-03)", () => {
  it("refuses a write of more than 200 ops", () => {
    const ops = Array.from({ length: WHITEBOARD_LIMITS.opsPerWrite + 1 }, () => add(stickyInput()));
    expect(codes(run(ops))).toEqual(["whiteboard_limit"]);
    expect(run(ops.slice(0, WHITEBOARD_LIMITS.opsPerWrite)).ok).toBe(true);
  });

  it("refuses a write that would pass 4,000 elements on a page, or 20,000 on the board", () => {
    const full = board();
    full.pageCounts = new Map([["p1", 4_000]]);
    full.total = 4_000;
    expect(codes(run([add(stickyInput())], full))).toEqual(["whiteboard_limit"]);
    const crowded = board([], ["p1", "p2"]);
    crowded.pageCounts = new Map([["p1", 4_000], ["p2", 3_999]]);
    crowded.total = 20_000;
    expect(codes(run([add(stickyInput({ page: "p2" }))], crowded))).toEqual(["whiteboard_limit"]);
    const one = board();
    one.pageCounts = new Map([["p1", 3_999]]);
    one.total = 3_999;
    expect(run([add(stickyInput())], one).ok).toBe(true);
    expect(codes(run([add(stickyInput()), add(stickyInput())], one))).toEqual(["whiteboard_limit"]);
  });

  it("counts a delete in the same write before the next add", () => {
    const one = board([sticky("a")]);
    one.pageCounts = new Map([["p1", 4_000]]);
    one.total = 4_000;
    expect(run([{ op: "delete", id: "a" }, add(stickyInput())], one).ok).toBe(true);
  });

  it("refuses text of more than 4,000 characters", () => {
    expect(codes(run([add(stickyInput({ text: "x".repeat(4_001) }))]))).toEqual(["whiteboard_text_too_long"]);
    expect(run([add(stickyInput({ text: "x".repeat(4_000) }))]).ok).toBe(true);
    expect(codes(run([{ op: "update", id: "a", set: { text: "y".repeat(4_001) } }], board([sticky("a")])))).toEqual(["whiteboard_text_too_long"]);
  });

  it("refuses a stroke of more than 2,000 points and a stroke with a broken pair", () => {
    const stroke = (points: number[]) => add({ type: "stroke", x: 0, y: 0, points, color: "ink", width: 3 });
    expect(codes(run([stroke(Array.from({ length: 4_002 }, (_, i) => i))]))).toEqual(["whiteboard_limit"]);
    expect(run([stroke(Array.from({ length: 4_000 }, (_, i) => i))]).ok).toBe(true);
    expect(codes(run([stroke([1, 2, 3])]))).toEqual(["whiteboard_shape"]);
    expect(codes(run([stroke([1.5, 2])]))).toEqual(["whiteboard_shape"]);
  });

  it("refuses a table of more than 30 rows or 8 columns, and a cell of more than 200 characters", () => {
    const table = (rows: string[][]) => add({ type: "table", x: 0, y: 0, w: 400, rows });
    expect(codes(run([table(Array.from({ length: 31 }, () => ["a"]))]))).toEqual(["whiteboard_limit"]);
    expect(codes(run([table([Array.from({ length: 9 }, () => "a")])]))).toEqual(["whiteboard_limit"]);
    expect(codes(run([table([["x".repeat(201)]])]))).toEqual(["whiteboard_text_too_long"]);
    expect(run([table(Array.from({ length: 30 }, () => Array.from({ length: 8 }, () => "a")))]).ok).toBe(true);
  });

  it("refuses coordinates and sizes outside the limits", () => {
    expect(codes(run([add(stickyInput({ x: 1_000_001 }))]))).toEqual(["whiteboard_limit"]);
    expect(codes(run([add(stickyInput({ w: 20_001 }))]))).toEqual(["whiteboard_limit"]);
    expect(codes(run([add(stickyInput({ h: 0 }))]))).toEqual(["whiteboard_limit"]);
    expect(codes(run([add(stickyInput({ h: 0.9 }))]))).toEqual(["whiteboard_limit"]);
  });
});

describe("number bounds", () => {
  const flat = (extra: Record<string, unknown> = {}) => add({ type: "sticky", w: 100, h: 80, text: "", color: "yellow", ...extra });
  const stroke = (extra: Record<string, unknown>) => add({ type: "stroke", x: 0, y: 0, points: [0, 0, 1, 1], color: "ink", width: 3, ...extra });

  it("refuses a number that is not finite", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(codes(run([add(stickyInput({ x: bad }))])), String(bad)).toEqual(["whiteboard_shape"]);
      expect(codes(run([add(stickyInput({ w: bad }))])), String(bad)).toEqual(["whiteboard_shape"]);
      expect(codes(run([stroke({ points: [0, bad] })])), String(bad)).toEqual(["whiteboard_shape"]);
      expect(codes(run([add({ type: "arrow", from: { x: bad, y: 0 }, to: { x: 1, y: 1 } })])), String(bad)).toEqual(["whiteboard_shape"]);
    }
    expect(parseWrite({ ops: [{ op: "delete", id: "a" }], layout: { kind: "row", gap: Number.NaN } }).ok).toBe(false);
  });

  it("keeps positions within the coordinate limit and sizes from 1 to the size limit", () => {
    const edge = WHITEBOARD_LIMITS.coordinate;
    expect(run([add(stickyInput({ x: edge, y: -edge }))]).ok).toBe(true);
    expect(codes(run([add(stickyInput({ y: -edge - 1 }))]))).toEqual(["whiteboard_limit"]);
    expect(run([add(stickyInput({ w: 1, h: WHITEBOARD_LIMITS.size }))]).ok).toBe(true);
    expect(codes(run([add(stickyInput({ w: 0.5 }))]))).toEqual(["whiteboard_limit"]);
    expect(codes(run([add({ type: "arrow", from: { x: edge + 1, y: 0 }, to: { x: 0, y: 0 } })]))).toEqual(["whiteboard_limit"]);
  });

  it("keeps stroke offsets within the size limit, whole, in pairs, and the width from 1 to 24", () => {
    const size = WHITEBOARD_LIMITS.size;
    expect(run([stroke({ points: [-size, size, 0, 0] })]).ok).toBe(true);
    expect(codes(run([stroke({ points: [size + 1, 0] })]))).toEqual(["whiteboard_limit"]);
    expect(codes(run([stroke({ points: [0, 0, 1] })]))).toEqual(["whiteboard_shape"]);
    expect(codes(run([stroke({ points: [0.5, 0] })]))).toEqual(["whiteboard_shape"]);
    expect(codes(run([stroke({ points: [] })]))).toEqual(["whiteboard_shape"]);
    expect(run([stroke({ width: 1 })]).ok && run([stroke({ width: WHITEBOARD_LIMITS.strokeWidth })]).ok).toBe(true);
    expect(codes(run([stroke({ width: 0.5 })]))).toEqual(["whiteboard_limit"]);
    expect(codes(run([stroke({ width: 25 })]))).toEqual(["whiteboard_limit"]);
  });

  it("keeps near.gap and layout.gap from 0 to 2,000, layout.at in range and layout.columns from 1 to 200", () => {
    const near = (gap: number) => run([flat()].map((op) => ({ ...op, near: { id: "a", side: "right", gap } })), board([sticky("a")]));
    expect(near(2_000).ok).toBe(true);
    expect(codes(near(2_001))).toEqual(["whiteboard_shape"]);
    expect(codes(near(-1))).toEqual(["whiteboard_shape"]);
    const layout = (value: Record<string, unknown>) => parseWrite({ ops: [{ op: "delete", id: "a" }], layout: { kind: "grid", ...value } }).ok;
    expect(layout({ gap: 2_000 })).toBe(true);
    expect(layout({ gap: 2_001 })).toBe(false);
    expect(layout({ gap: -1 })).toBe(false);
    expect(layout({ at: { x: WHITEBOARD_LIMITS.coordinate, y: 0 } })).toBe(true);
    expect(layout({ at: { x: WHITEBOARD_LIMITS.coordinate + 1, y: 0 } })).toBe(false);
    expect(layout({ columns: 200 })).toBe(true);
    expect(layout({ columns: 201 })).toBe(false);
    expect(layout({ columns: 0 })).toBe(false);
    expect(layout({ columns: 1.5 })).toBe(false);
  });

  it("keeps hints and arrow labels within 200 characters", () => {
    expect(codes(run([add(stickyInput({ hint: "h".repeat(201) }))]))).toEqual(["whiteboard_text_too_long"]);
    expect(codes(run([add({ type: "arrow", from: { x: 0, y: 0 }, to: { x: 5, y: 5 }, label: "l".repeat(201) })]))).toEqual(["whiteboard_text_too_long"]);
    expect(run([add({ type: "arrow", from: { x: 0, y: 0 }, to: { x: 5, y: 5 }, label: "l".repeat(200), hint: "h".repeat(200) })]).ok).toBe(true);
  });
});

describe("shape", () => {
  it("refuses an unknown type, a missing field and an unknown field", () => {
    expect(codes(run([add({ type: "blob", x: 0, y: 0 })]))).toEqual(["whiteboard_shape"]);
    expect(codes(run([add({ type: "sticky", x: 0, y: 0, text: "no size" })]))).toEqual(["whiteboard_shape"]);
    expect(codes(run([add(stickyInput({ extra: 1 }))]))).toEqual(["whiteboard_shape"]);
    expect(codes(run([add(stickyInput({ color: "chartreuse" }))]))).toEqual(["whiteboard_shape"]);
    expect(codes(run([add(stickyInput({ id: "bad id" }))]))).toEqual(["whiteboard_shape"]);
    expect(codes(run([{ op: "paint" }]))).toEqual(["whiteboard_shape"]);
  });

  it("accepts a brand colour name", () => {
    expect(run([add(stickyInput({ color: "brand:accent" }))]).ok).toBe(true);
    expect(codes(run([add(stickyInput({ color: "brand:nothing" }))]))).toEqual(["whiteboard_shape"]);
  });

  it("refuses an order key that the order module cannot use, and takes one that it can", () => {
    expect(codes(run([add(stickyInput({ z: "a0" }))]))).toEqual(["whiteboard_shape"]);
    expect(codes(run([add(stickyInput({ z: "no way" }))]))).toEqual(["whiteboard_shape"]);
    expect(run([add(stickyInput({ z: "a1" }))]).ok).toBe(true);
  });

  it("refuses a change of type or id and a change of a server field", () => {
    const state = board([sticky("a")]);
    for (const set of [{ type: "text" }, { id: "b" }, { rev: 9 }, { by: { kind: "person", id: "x" } }, { updatedAt: 1 }, { w: null }, { x: "far" }]) {
      expect(codes(run([{ op: "update", id: "a", set }], state)), JSON.stringify(set)).toEqual(["whiteboard_shape"]);
    }
    expect(codes(run([{ op: "update", id: "a", set: {} }], state))).toEqual(["whiteboard_shape"]);
  });

  it("refuses a write that is not a list of ops", () => {
    expect(parseWrite(null).ok).toBe(false);
    expect(parseWrite({ ops: [] }).ok).toBe(false);
    expect(parseWrite({ ops: [{ op: "delete", id: "a" }], more: 1 }).ok).toBe(false);
    expect(parseWrite({ ops: [{ op: "delete", id: "a" }], layout: { kind: "spiral" } }).ok).toBe(false);
  });

  it("asks for both x and y, or neither", () => {
    expect(codes(run([add({ type: "sticky", x: 1, w: 10, h: 10, text: "", color: "blue" })]))).toEqual(["whiteboard_shape"]);
  });
});

describe("arrows", () => {
  it("refuses an arrow with an end that is not on the page", () => {
    expect(codes(run([add({ type: "arrow", from: { id: "a" }, to: { id: "ghost" } })], board([sticky("a")])))).toEqual(["whiteboard_arrow_end"]);
    const other = board([sticky("a"), sticky("b", 0, 0, { page: "p2" })], ["p1", "p2"]);
    expect(codes(run([add({ type: "arrow", from: { id: "a" }, to: { id: "b" } })], other))).toEqual(["whiteboard_arrow_end"]);
  });

  it("accepts an arrow to an element that the same write adds, and an arrow with free points", () => {
    expect(run([add({ type: "arrow", from: { id: "a" }, to: { id: "n" } }), add(stickyInput({ id: "n" }))], board([sticky("a")])).ok).toBe(true);
    expect(run([add({ type: "arrow", from: { x: 0, y: 0 }, to: { x: 100, y: 100 } })]).ok).toBe(true);
  });

  it("refuses an update that points an arrow at nothing", () => {
    const state = board([sticky("a"), sticky("b"), arrow("ar", "a", "b")]);
    expect(codes(run([{ op: "update", id: "ar", set: { to: { id: "ghost" } } }], state))).toEqual(["whiteboard_arrow_end"]);
  });

  it("refuses to delete an element that an arrow still ends at, unless the same write deletes the arrow", () => {
    const state = board([sticky("a"), sticky("b"), arrow("ar", "a", "b")]);
    const refused = refusedOf(run([{ op: "delete", id: "b" }], state));
    expect(refused.map((one) => [one.index, one.code, one.id])).toEqual([[0, "whiteboard_arrow_end", "b"]]);
    expect(run([{ op: "delete", id: "b" }, { op: "delete", id: "ar" }], state).ok).toBe(true);
  });

  it("refuses to move an element away from an arrow that ends at it", () => {
    const state = board([sticky("a"), sticky("b"), arrow("ar", "a", "b")], ["p1", "p2"]);
    expect(codes(run([{ op: "update", id: "b", set: { page: "p2" } }], state))).toEqual(["whiteboard_arrow_end"]);
  });
});

describe("z-order keys of many adds", () => {
  it("keep rising, stay short and stay valid for a full page of 4,000 adds", () => {
    const ops = Array.from({ length: WHITEBOARD_LIMITS.opsPerWrite }, () => add(stickyInput()));
    let state = board();
    let last = "";
    for (let round = 0; round < 20; round++) {
      const check = run(ops, state, PERSON);
      if (!check.ok) throw new Error(JSON.stringify(check.refused[0]));
      for (const el of check.applied.upserts) {
        expect(el.z > last).toBe(true);
        last = el.z;
      }
      state = board([...state.elements.values(), ...check.applied.upserts]);
    }
    expect(last.length).toBeLessThanOrEqual(80);
    expect(codes(run([{ op: "update", id: "e1", set: { text: "again" } }], state, PERSON))).toEqual([]);
  });
});

describe("images", () => {
  const image = (extra: Record<string, unknown>) => add({ type: "image", x: 0, y: 0, w: 100, h: 100, alt: "pic", ...extra });

  it("takes exactly one of an attachment and an svg", () => {
    expect(codes(run([image({})]))).toEqual(["whiteboard_shape"]);
    expect(codes(run([image({ attachment: "a.png", svg: "<svg xmlns='http://www.w3.org/2000/svg'/>" })]))).toEqual(["whiteboard_shape"]);
  });

  it("keeps an attachment that the conversation may use", () => {
    const check = run([image({ attachment: "photo-1.png" })], board(), BOT, { attachmentOk: (name) => name === "photo-1.png" });
    expect(check.ok && (check.applied.upserts[0] as { attachment?: string }).attachment).toBe("photo-1.png");
  });

  it("refuses an attachment that the conversation may not use, or any attachment when no check is given", () => {
    expect(codes(run([image({ attachment: "photo-1.png" })], board(), BOT, { attachmentOk: () => false }))).toEqual(["whiteboard_shape"]);
    expect(codes(run([image({ attachment: "photo-1.png" })]))).toEqual(["whiteboard_shape"]);
  });

  it("refuses a name that is not a plain stored file name", () => {
    for (const attachment of ["..", "../avatar.png", "a/b.png", "a\\b.png", "/api/attachments/photo-1.png", "photo.png\0", ".png", "a.", "avatar"]) {
      expect(codes(run([image({ attachment })], board(), BOT, { attachmentOk: () => true })), attachment).toEqual(["whiteboard_shape"]);
    }
  });

  it("refuses an svg with a script, an event attribute or a foreignObject (AC-09)", () => {
    for (const svg of [
      "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>",
      "<svg xmlns='http://www.w3.org/2000/svg' onload='x()'><rect width='1' height='1'/></svg>",
      "<svg xmlns='http://www.w3.org/2000/svg'><foreignObject><div/></foreignObject></svg>",
    ]) expect(codes(run([image({ svg })])), svg).toEqual(["whiteboard_svg_refused"]);
  });

  it("refuses an svg of more than 100 KB", () => {
    const svg = `<svg xmlns='http://www.w3.org/2000/svg'>${"<rect width='1' height='1'/>".repeat(5_000)}</svg>`;
    expect(Buffer.byteLength(svg)).toBeGreaterThan(WHITEBOARD_LIMITS.svgBytes);
    expect(codes(run([image({ svg })]))).toEqual(["whiteboard_svg_refused"]);
  });

  it("stores the svg that the sanitizer returns", () => {
    const check = run([image({ svg: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><circle cx='5' cy='5' r='4' fill='red'/></svg>" })]);
    expect(check.ok && typeof (check.applied.upserts[0] as { svg?: string }).svg).toBe("string");
  });
});

describe("locked elements and typing marks (AC-27)", () => {
  it("lets only a person change or delete a locked element", () => {
    const state = board([sticky("a", 0, 0, { locked: true })]);
    expect(codes(run([{ op: "update", id: "a", set: { text: "x" } }], state))).toEqual(["whiteboard_locked"]);
    expect(codes(run([{ op: "delete", id: "a" }], state))).toEqual(["whiteboard_locked"]);
    expect(run([{ op: "update", id: "a", set: { text: "x" } }], state, PERSON).ok).toBe(true);
    expect(run([{ op: "update", id: "a", set: { locked: null } }], state, PERSON).ok).toBe(true);
    expect(run([{ op: "delete", id: "a" }], state, PERSON).ok).toBe(true);
  });

  it("does not let a bot lock an element", () => {
    expect(codes(run([add(stickyInput({ locked: true }))]))).toEqual(["whiteboard_locked"]);
    expect(run([add(stickyInput({ locked: true }))], board(), PERSON).ok).toBe(true);
    expect(codes(run([{ op: "update", id: "a", set: { locked: true } }], board([sticky("a")])))).toEqual(["whiteboard_locked"]);
    expect(run([{ op: "update", id: "a", set: { locked: true } }], board([sticky("a")]), PERSON).ok).toBe(true);
  });

  it("refuses a bot an element that a person is typing in, and not a person", () => {
    const state = board([sticky("a"), sticky("b")]);
    const busy = (id: string) => id === "a";
    expect(codes(run([{ op: "update", id: "a", set: { text: "x" } }, { op: "update", id: "b", set: { text: "y" } }], state, BOT, { busy }))).toEqual(["whiteboard_busy"]);
    expect(codes(run([{ op: "delete", id: "a" }], state, BOT, { busy }))).toEqual(["whiteboard_busy"]);
    expect(run([{ op: "update", id: "a", set: { text: "x" } }], state, PERSON, { busy }).ok).toBe(true);
  });
});

describe("placement", () => {
  const overlaps = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) =>
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  it("places an add beside another element with near, and refuses a near that names nothing (AC-19)", () => {
    const anchor = sticky("anchor", 100, 100);
    const check = run([add({ type: "sticky", w: 100, h: 80, text: "next", color: "green" }, { id: "anchor", side: "right", gap: 40 })], board([anchor]));
    if (!check.ok) throw new Error(JSON.stringify(check.refused));
    const placed = check.applied.upserts[0] as unknown as { x: number; y: number; w: number; h: number };
    expect(placed.x).toBeGreaterThanOrEqual((anchor as unknown as { x: number }).x + 100 + 40 - 0.001);
    expect(overlaps(placed, anchor as unknown as typeof placed)).toBe(false);
    expect(codes(run([add({ type: "sticky", w: 100, h: 80, text: "", color: "green" }, { id: "ghost", side: "right" })], board([anchor])))).toEqual(["whiteboard_unknown_element"]);
  });

  it("lays out adds without x and y in a row, in op order, without overlap (AC-20)", () => {
    const flat = (text: string) => add({ type: "sticky", w: 100, h: 80, text, color: "yellow" });
    const check = run([flat("one"), flat("two"), flat("three")], board(), BOT, { layout: { kind: "row", gap: 20, at: { x: 0, y: 0 } } });
    if (!check.ok) throw new Error(JSON.stringify(check.refused));
    const boxes = check.applied.upserts as unknown as Array<{ x: number; y: number; w: number; h: number }>;
    expect(boxes[0]!.x < boxes[1]!.x && boxes[1]!.x < boxes[2]!.x).toBe(true);
    expect(overlaps(boxes[0]!, boxes[1]!) || overlaps(boxes[1]!, boxes[2]!) || overlaps(boxes[0]!, boxes[2]!)).toBe(false);
    expect(boxes[1]!.x - (boxes[0]!.x + 100)).toBeGreaterThanOrEqual(20 - 0.001);
  });

  it("keeps an element that has its own x and y where it is", () => {
    const check = run([add(stickyInput({ x: 7, y: 9 }))]);
    expect(check.ok && check.applied.upserts[0]).toMatchObject({ x: 7, y: 9 });
  });
});

describe("refusals", () => {
  it("lists every refused op, and nothing applies when one is refused", () => {
    const check = run([add(stickyInput({ id: "ok" })), add(stickyInput({ text: "x".repeat(5_000) })), { op: "delete", id: "ghost" }], board());
    expect(check.ok).toBe(false);
    expect(refusedOf(check).map((one) => one.index)).toEqual([1, 2]);
  });
});
