import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WHITEBOARD_LIMITS, type WhiteboardAuthor, type WhiteboardFrame } from "../../shared/whiteboard.ts";
import { createWhiteboardHost, type WhiteboardHost } from "./whiteboard-host.ts";

const BOT: WhiteboardAuthor = { kind: "bot", id: "bot-1" };
const OTHER_BOT: WhiteboardAuthor = { kind: "bot", id: "bot-2" };
const PERSON: WhiteboardAuthor = { kind: "person", id: "p_rama" };

const sticky = (extra: Record<string, unknown> = {}) => ({ type: "sticky", x: 0, y: 0, w: 100, h: 80, text: "note", color: "yellow", ...extra });
const add = (extra: Record<string, unknown> = {}) => ({ op: "add", element: sticky(extra) });

describe("the whiteboard host", () => {
  let frames: WhiteboardFrame[];
  let host: WhiteboardHost;
  let boardId: string;
  let ids: number;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
    frames = [];
    ids = 0;
    host = createWhiteboardHost({ dataDir: ":memory:", emit: (frame) => frames.push(frame), newId: () => `id-${(ids += 1)}` });
    boardId = host.create({ threadId: "t1", creator: PERSON }).id;
    frames.length = 0;
  });
  afterEach(() => {
    host.close();
    vi.useRealTimers();
  });
  const write = (ops: unknown[], actor: WhiteboardAuthor = BOT, id = boardId) => {
    const out = host.write(id, { ops }, actor);
    if (!out.ok) throw new Error(JSON.stringify(out.refused));
    return out.result;
  };

  it("creates a board in a thread with one page and tells the viewers", () => {
    const board = host.create({ threadId: "t2", title: "  Launch  ", creator: PERSON });
    expect(board).toMatchObject({ threadId: "t2", title: "Launch", seq: 0, elementCount: 0, createdBy: PERSON });
    expect(board.pages).toHaveLength(1);
    expect(frames).toEqual([{ kind: "whiteboard.changed", boardId: board.id, threadId: "t2", boardSeq: 0, board }]);
    expect(host.create({ threadId: "t2", creator: PERSON }).title).toBe("Whiteboard");
    expect(host.list("t2")).toHaveLength(2);
    expect(host.list("t1")).toHaveLength(1);
  });

  it("reads a summary and one page, and refuses a page that is not there", () => {
    write([add({ id: "a" })]);
    expect(host.board(boardId)).toMatchObject({ id: boardId, page: "p1", elements: [{ id: "a" }], seq: 1 });
    expect(host.board(boardId, "nope")).toBeNull();
    expect(host.board("none")).toBeNull();
  });

  describe("a write", () => {
    it("is one transaction: it raises the seq by 1 and answers with the revs and the changed ids", () => {
      write([add({ id: "a" }), add({ id: "b" })]);
      const result = write([{ op: "update", id: "a", set: { text: "x" } }, { op: "delete", id: "b" }, add({ id: "c" })]);
      expect(result).toMatchObject({ seq: 2, revs: { a: 2, c: 1 }, added: ["c"], changed: ["a"], removed: ["b"] });
      expect(result.writeId).toBeTruthy();
      expect(host.summary(boardId)).toMatchObject({ seq: 2, elementCount: 2 });
    });

    it("changes nothing and sends nothing when one op is refused (AC-02)", () => {
      write([add({ id: "a" })]);
      frames.length = 0;
      const out = host.write(boardId, { ops: [{ op: "update", id: "a", set: { text: "fine" } }, { op: "update", id: "ghost", set: { text: "x" } }] }, BOT);
      expect(out.ok).toBe(false);
      expect(host.summary(boardId)?.seq).toBe(1);
      expect(host.board(boardId)!.elements[0]).toMatchObject({ text: "note", rev: 1 });
      expect(frames).toEqual([]);
    });

    it("answers a missing board with a not found problem", () => {
      expect(host.write("none", { ops: [add()] }, BOT)).toMatchObject({ ok: false, code: "whiteboard_not_found" });
    });

    it("lists the layout issues of the touched elements, the worst first, at most 5 (AC-23 host half)", () => {
      const crowd = Array.from({ length: 12 }, (_, i) => add({ id: `s${i}`, x: 0, y: 0 }));
      const result = write(crowd);
      expect(result.issues.length).toBeGreaterThan(0);
      expect(result.issues.length).toBeLessThanOrEqual(5);
      expect(result.issues.map((issue) => issue.severity)).toEqual(result.issues.map((issue) => issue.severity).sort((a, b) => b - a));
      expect(result.issues.some((issue) => issue.kind === "overlap")).toBe(true);
      expect(result.moreIssues).toBeGreaterThanOrEqual(0);
      expect(write([add({ id: "far", x: 5000, y: 5000 })]).issues).toEqual([]);
    });
  });

  describe("the live frame (AC-11)", () => {
    it("carries the changed elements and the removed ids when there are 50 or fewer and 16 KB or less", () => {
      write([add({ id: "a" })]);
      frames.length = 0;
      write([{ op: "update", id: "a", set: { text: "x" } }, add({ id: "b" })]);
      expect(frames).toHaveLength(1);
      const frame = frames[0] as Extract<WhiteboardFrame, { kind: "whiteboard.changed" }>;
      expect(frame).toMatchObject({ kind: "whiteboard.changed", boardId, threadId: "t1", boardSeq: 2, removed: [] });
      expect(frame.elements?.map((el) => el.id).sort()).toEqual(["a", "b"]);
    });

    it("carries a removed id with the elements", () => {
      write([add({ id: "a" }), add({ id: "b" })]);
      frames.length = 0;
      write([{ op: "delete", id: "b" }]);
      expect(frames).toEqual([{ kind: "whiteboard.changed", boardId, threadId: "t1", boardSeq: 2, elements: [], removed: ["b"] }]);
    });

    it("carries exactly 50 elements and only the seq for 51", () => {
      write(Array.from({ length: 50 }, (_, i) => add({ id: `a${i}`, x: i * 200 })));
      expect((frames[0] as { elements?: unknown[] }).elements).toHaveLength(50);
      frames.length = 0;
      write(Array.from({ length: 51 }, (_, i) => add({ id: `b${i}`, x: i * 200, y: 500 })));
      expect(frames).toEqual([{ kind: "whiteboard.changed", boardId, threadId: "t1", boardSeq: 2 }]);
    });

    it("carries only the seq when the elements are over 16 KB", () => {
      write([add({ id: "small" })]);
      frames.length = 0;
      write(Array.from({ length: 6 }, (_, i) => add({ id: `big${i}`, x: i * 300, y: 500, text: "t".repeat(3_000) })));
      expect(frames).toEqual([{ kind: "whiteboard.changed", boardId, threadId: "t1", boardSeq: 2 }]);
      expect(JSON.stringify(host.board(boardId)!.elements).length).toBeGreaterThan(WHITEBOARD_LIMITS.frameBytes);
    });
  });

  describe("titles, brand and pages", () => {
    it("renames, sets the brand and edits the pages, each with a frame that carries the summary", () => {
      const renamed = host.rename(boardId, " Roadmap ");
      expect(renamed).toMatchObject({ title: "Roadmap", seq: 1 });
      expect(frames.at(-1)).toMatchObject({ kind: "whiteboard.changed", boardSeq: 1, board: { title: "Roadmap" } });
      const branded = host.setBrand(boardId, { name: "Acme", colors: { brand: "#112233" } });
      expect(branded).toMatchObject({ seq: 2, brand: { name: "Acme" } });
      expect(host.setBrand(boardId, null)).toMatchObject({ seq: 3 });
      expect(host.summary(boardId)?.brand).toBeUndefined();
      const paged = host.setPages(boardId, [{ id: "p1", name: "Intro" }, { name: "Plan" }]);
      expect("pages" in paged && paged.pages.map((page) => [page.id, page.name])).toEqual([["p1", "Intro"], ["p2", "Plan"]]);
      expect(host.changes(boardId, 0)).toMatchObject({ seq: 4, board: { title: "Roadmap" } });
    });

    it("refuses a bad title, too many pages and the removal of a page that holds elements", () => {
      expect(host.rename(boardId, "   ")).toMatchObject({ ok: false });
      expect(host.rename(boardId, "x".repeat(121))).toMatchObject({ ok: false, code: "whiteboard_text_too_long" });
      expect(host.setPages(boardId, Array.from({ length: 21 }, (_, i) => ({ name: `P${i}` })))).toMatchObject({ ok: false, code: "whiteboard_limit" });
      expect(host.setPages(boardId, [])).toMatchObject({ ok: false, code: "whiteboard_limit" });
      expect(host.setPages(boardId, [{ id: "p1", name: "a" }, { id: "p1", name: "b" }])).toMatchObject({ ok: false, code: "whiteboard_shape" });
      host.setPages(boardId, [{ id: "p1", name: "One" }, { id: "p2", name: "Two" }]);
      write([add({ id: "a", page: "p2" })]);
      expect(host.setPages(boardId, [{ id: "p1", name: "One" }])).toMatchObject({ ok: false, code: "whiteboard_shape" });
      write([{ op: "delete", id: "a" }]);
      expect(host.setPages(boardId, [{ id: "p1", name: "One" }])).toMatchObject({ pages: [{ id: "p1" }] });
    });
  });

  it("hides a deleted board with a frame, and brings it back with a frame", () => {
    write([add({ id: "a" })]);
    frames.length = 0;
    expect(host.remove(boardId)).toBe(true);
    expect(frames).toEqual([{ kind: "whiteboard.deleted", boardId, threadId: "t1" }]);
    expect(host.board(boardId)).toBeNull();
    expect(host.write(boardId, { ops: [add()] }, PERSON)).toMatchObject({ ok: false, code: "whiteboard_not_found" });
    frames.length = 0;
    expect(host.restore(boardId)).toMatchObject({ id: boardId, elementCount: 1 });
    expect(frames).toHaveLength(1);
    expect(host.board(boardId)!.elements).toHaveLength(1);
    expect(host.remove("none")).toBe(false);
  });

  describe("undo of one write (AC-25 host half)", () => {
    it("restores each element whose rev is still the rev the write gave it, and counts the rest as skipped", () => {
      write([add({ id: "a", text: "before" }), add({ id: "b", text: "before" }), add({ id: "c" })]);
      const bot = write([{ op: "update", id: "a", set: { text: "bot" } }, { op: "update", id: "b", set: { text: "bot" } }, { op: "delete", id: "c" }, add({ id: "d", x: 900 })], BOT);
      write([{ op: "update", id: "b", set: { text: "person" } }], PERSON);
      frames.length = 0;
      const undone = host.undo(bot.writeId, PERSON);
      expect(undone).toMatchObject({ ok: true, restored: 3, skipped: 1 });
      const text = Object.fromEntries(host.board(boardId)!.elements.map((el) => [el.id, (el as { text?: string }).text]));
      expect(text).toEqual({ a: "before", b: "person", c: "note" });
      expect(host.board(boardId)!.elements.find((el) => el.id === "a")).toMatchObject({ rev: 3, by: PERSON });
      expect(frames).toHaveLength(1);
    });

    it("skips the removal of an element that someone else's arrow now points at", () => {
      const bot = write([add({ id: "a" }), add({ id: "b", x: 400 })], BOT);
      write([{ op: "add", element: { type: "arrow", id: "ar", from: { id: "a" }, to: { id: "b" } } }], PERSON);
      expect(host.undo(bot.writeId, PERSON)).toMatchObject({ ok: true, restored: 0, skipped: 2 });
      expect(host.board(boardId)!.elements.map((el) => el.id).sort()).toEqual(["a", "ar", "b"]);
    });

    it("refuses a second undo, an unknown write and a write of a deleted board", () => {
      const bot = write([add({ id: "a" })], BOT);
      expect(host.undo(bot.writeId, PERSON)).toMatchObject({ ok: true, restored: 1 });
      expect(host.board(boardId)!.elements).toEqual([]);
      expect(host.undo(bot.writeId, PERSON)).toMatchObject({ ok: false, code: "whiteboard_changed", undone: true });
      expect(host.undo("none", PERSON)).toMatchObject({ ok: false, code: "whiteboard_not_found" });
    });

    it("can undo a delete and puts the element back with a higher rev", () => {
      write([add({ id: "a" })]);
      const bot = write([{ op: "delete", id: "a" }], BOT);
      expect(host.undo(bot.writeId, PERSON)).toMatchObject({ ok: true, restored: 1, skipped: 0 });
      expect(host.board(boardId)!.elements[0]).toMatchObject({ id: "a", rev: 2 });
      const since = host.changes(boardId, 2);
      expect(since && "removed" in since && since.removed).toEqual([]);
    });
  });

  describe("claims (AC-15 host half)", () => {
    it("announces a claim with an area or ids and removes it again", () => {
      const claim = host.claim(boardId, BOT.id, { area: { x: 0, y: 0, w: 400, h: 300 } });
      expect(claim).toMatchObject({ botId: BOT.id, page: "p1", area: { w: 400 }, expiresAt: Date.now() + WHITEBOARD_LIMITS.claimTtlMs });
      expect(frames).toEqual([{ kind: "whiteboard.claim", boardId, threadId: "t1", botId: BOT.id, claim }]);
      expect(host.claims(boardId)).toEqual([claim]);
      frames.length = 0;
      expect(host.clearClaim(boardId, BOT.id)).toBe(true);
      expect(frames).toEqual([{ kind: "whiteboard.claim", boardId, threadId: "t1", botId: BOT.id, claim: null }]);
      expect(host.clearClaim(boardId, BOT.id)).toBe(false);
      expect(host.claims(boardId)).toEqual([]);
    });

    it("removes the claim 2 minutes after the last write of that bot, and a write moves the time on", () => {
      host.claim(boardId, BOT.id, { ids: ["a"] });
      host.claim(boardId, OTHER_BOT.id, {});
      frames.length = 0;
      vi.advanceTimersByTime(90_000);
      write([add({ id: "a" })], BOT);
      vi.advanceTimersByTime(60_000);
      expect(host.claims(boardId).map((claim) => claim.botId)).toEqual([BOT.id]);
      expect(frames.filter((frame) => frame.kind === "whiteboard.claim" && frame.claim === null)).toEqual([{ kind: "whiteboard.claim", boardId, threadId: "t1", botId: OTHER_BOT.id, claim: null }]);
      vi.advanceTimersByTime(60_001);
      expect(host.claims(boardId)).toEqual([]);
      expect(frames.filter((frame) => frame.kind === "whiteboard.claim" && frame.claim === null)).toHaveLength(2);
    });

    it("does not extend a claim for a write of a person or of another bot", () => {
      host.claim(boardId, BOT.id, {});
      vi.advanceTimersByTime(100_000);
      write([add({ id: "p" })], PERSON);
      write([add({ id: "o", x: 300 })], OTHER_BOT);
      vi.advanceTimersByTime(20_001);
      expect(host.claims(boardId)).toEqual([]);
    });

    it("runs a timer only while a claim exists", () => {
      const base = vi.getTimerCount();
      host.claim(boardId, BOT.id, {});
      expect(vi.getTimerCount()).toBe(base + 1);
      host.clearClaim(boardId, BOT.id);
      expect(vi.getTimerCount()).toBe(base);
      host.claim(boardId, BOT.id, {});
      vi.advanceTimersByTime(WHITEBOARD_LIMITS.claimTtlMs + 1);
      expect(vi.getTimerCount()).toBe(base);
    });

    it("drops the claims of a deleted board and refuses a claim on a missing page or board", () => {
      host.claim(boardId, BOT.id, {});
      host.remove(boardId);
      expect(host.claims(boardId)).toEqual([]);
      expect(host.claim("none", BOT.id, {})).toMatchObject({ ok: false, code: "whiteboard_not_found" });
      host.restore(boardId);
      expect(host.claim(boardId, BOT.id, { page: "nope" })).toMatchObject({ ok: false, code: "whiteboard_page_missing" });
      expect(host.claim(boardId, BOT.id, { area: { x: 0, y: 0, w: -1, h: 5 } })).toMatchObject({ ok: false, code: "whiteboard_shape" });
      expect(host.claim(boardId, BOT.id, { ids: Array.from({ length: 51 }, (_, i) => `e${i}`) })).toMatchObject({ ok: false, code: "whiteboard_limit" });
    });
  });

  describe("typing marks (AC-27 host half)", () => {
    it("refuses a bot an element for 30 seconds after the last mark, and never refuses a person", () => {
      write([add({ id: "a" }), add({ id: "b", x: 300 })]);
      expect(host.typing(boardId, "a")).toBe(true);
      const attempt = (id: string, actor: WhiteboardAuthor = BOT) => host.write(boardId, { ops: [{ op: "update", id, set: { text: "x" } }] }, actor);
      expect(attempt("a")).toMatchObject({ ok: false, code: "whiteboard_busy" });
      expect(attempt("b").ok).toBe(true);
      expect(attempt("a", PERSON).ok).toBe(true);
      vi.advanceTimersByTime(29_000);
      host.typing(boardId, "a");
      vi.advanceTimersByTime(29_000);
      expect(attempt("a")).toMatchObject({ ok: false, code: "whiteboard_busy" });
      vi.advanceTimersByTime(1_001);
      expect(host.busy(boardId, "a")).toBe(false);
      expect(attempt("a").ok).toBe(true);
    });

    it("ignores a mark for an element that is not there", () => {
      expect(host.typing(boardId, "ghost")).toBe(false);
      expect(host.typing("none", "a")).toBe(false);
    });
  });
});
