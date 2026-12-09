import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";

import { WHITEBOARD_LIMITS, type WhiteboardAuthor, type WhiteboardElement } from "../../shared/whiteboard.ts";
import { openWhiteboardStore, type WhiteboardStore } from "./store.ts";
import { applyWrite } from "./validate.ts";

const PERSON: WhiteboardAuthor = { kind: "person", id: "p_rama" };
const BOT: WhiteboardAuthor = { kind: "bot", id: "bot-1" };
const DAY = 24 * 60 * 60 * 1000;

describe("the whiteboard store", () => {
  const dirs: string[] = [];
  const stores: WhiteboardStore[] = [];
  let clock = 1_800_000_000_000;
  const now = () => clock;
  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const open = (dir = ":memory:", onPurged?: (names: string[]) => void) => {
    const store = openWhiteboardStore(dir, { now, ...(onPurged ? { onPurged } : {}) });
    stores.push(store);
    return store;
  };
  const folder = () => {
    const dir = mkdtempSync(join(tmpdir(), "whiteboards-"));
    dirs.push(dir);
    return dir;
  };
  const make = (store: WhiteboardStore, id = "b1", threadId = "t1") =>
    store.create({ id, threadId, title: "Plan", pages: [{ id: "p1", name: "Page 1", at: 1 }], creator: PERSON });
  const sticky = (id: string, extra: Record<string, unknown> = {}): WhiteboardElement =>
    ({ id, page: "p1", z: id, rev: 1, by: PERSON, updatedAt: 1, type: "sticky", x: 0, y: 0, w: 100, h: 80, text: id, color: "yellow", ...extra }) as WhiteboardElement;
  const put = (store: WhiteboardStore, id: string, upserts: WhiteboardElement[], removed: string[] = []) => store.commit(id, { upserts, removed, now: now() });

  it("keeps the file private to its owner", () => {
    const dir = folder();
    make(open(dir));
    expect(statSync(join(dir, "whiteboards.db")).mode & 0o777).toBe(0o600);
  });

  it("stores each element as one row, and every change to an element raises its rev by 1 (AC-01)", () => {
    const dir = folder();
    const store = open(dir);
    make(store);
    const apply = (ops: unknown[], actor = BOT) => {
      const state = store.state("b1")!;
      const checked = applyWrite({ ops }, { elements: state.elements, pages: state.summary.pages, pageCounts: state.pageCounts, total: state.summary.elementCount, nextE: state.nextE }, { actor, now: now() });
      if (!checked.ok) throw new Error(JSON.stringify(checked.refused));
      store.commit("b1", { upserts: checked.applied.upserts, removed: checked.applied.removed, nextE: checked.applied.nextE, now: now() });
    };
    apply([{ op: "add", element: { type: "sticky", id: "a", x: 0, y: 0, w: 10, h: 10, text: "one", color: "blue" } }, { op: "add", element: { type: "text", id: "b", x: 5, y: 5, w: 50, text: "two" } }]);
    const raw = new DatabaseSync(join(dir, "whiteboards.db"), { readOnly: true });
    const rows = () => raw.prepare("SELECT id, rev, seq FROM elements WHERE board_id = 'b1' ORDER BY id").all();
    expect(rows()).toEqual([{ id: "a", rev: 1, seq: 1 }, { id: "b", rev: 1, seq: 1 }]);
    apply([{ op: "update", id: "a", set: { text: "uno" } }]);
    apply([{ op: "update", id: "a", set: { text: "eins" } }, { op: "update", id: "b", set: { text: "zwei" } }]);
    expect(rows()).toEqual([{ id: "a", rev: 3, seq: 3 }, { id: "b", rev: 2, seq: 3 }]);
    expect(store.summary("b1")).toMatchObject({ seq: 3, elementCount: 2 });
    raw.close();
  });

  it("lists a thread's boards, hides a deleted one at once and gives it back on restore", () => {
    const store = open();
    make(store, "b1", "t1");
    make(store, "b2", "t1");
    make(store, "b3", "t2");
    expect(store.listByThread("t1").map((one) => one.id)).toEqual(["b1", "b2"]);
    expect(store.remove("b1")).toBe(true);
    expect(store.listByThread("t1").map((one) => one.id)).toEqual(["b2"]);
    expect(store.summary("b1")).toBeNull();
    expect(store.state("b1")).toBeNull();
    expect(store.summary("b1", true)?.deletedAt).toBe(clock);
    expect(store.remove("b1")).toBe(false);
    expect(store.restore("b1")?.deletedAt).toBeUndefined();
    expect(store.listByThread("t1").map((one) => one.id)).toEqual(["b1", "b2"]);
    expect(store.restore("b2")).toBeNull();
  });

  it("keeps a deleted board for 30 days, then removes it and the pictures that no other board holds (AC-05)", () => {
    const purged: string[][] = [];
    const store = open(":memory:", (names) => purged.push(names));
    make(store, "b1");
    make(store, "b2");
    const image = (id: string, attachment: string) => ({ ...sticky(id), type: "image", attachment, alt: "", svg: undefined }) as unknown as WhiteboardElement;
    put(store, "b1", [image("i1", "own.png"), image("i2", "shared.png"), sticky("s1")]);
    put(store, "b2", [image("i3", "shared.png")]);
    store.remove("b1");
    expect(store.attachments().sort()).toEqual(["own.png", "shared.png"]);
    clock += 29 * DAY;
    store.sweep();
    expect(store.summary("b1", true)).not.toBeNull();
    clock += 2 * DAY;
    expect(store.sweep()).toBe(1);
    expect(store.summary("b1", true)).toBeNull();
    expect(store.pageElements("b1", "p1")).toEqual([]);
    expect(store.changes("b1", 0)).toBeNull();
    expect(purged).toEqual([["own.png"]]);
    expect(store.attachments()).toEqual(["shared.png"]);
  });

  it("sweeps a board that expired while the app was closed, when the store opens", () => {
    const dir = folder();
    const first = open(dir);
    make(first);
    first.remove("b1");
    first.close();
    stores.pop();
    clock += 31 * DAY;
    const second = open(dir);
    expect(second.summary("b1", true)).toBeNull();
  });

  it("keeps the release of a purged picture until it is done, across a restart, and does not signal while it opens", () => {
    const dir = folder();
    const first = open(dir);
    make(first);
    put(first, "b1", [{ ...sticky("i1"), type: "image", attachment: "own.png", alt: "", svg: undefined } as unknown as WhiteboardElement]);
    first.remove("b1");
    first.close();
    stores.pop();
    clock += 31 * DAY;
    const signals: string[][] = [];
    const second = open(dir, (names) => signals.push(names));
    expect(signals).toEqual([]);
    expect(second.pendingReleases()).toEqual(["own.png"]);
    second.close();
    stores.pop();
    const third = open(dir);
    expect(third.pendingReleases()).toEqual(["own.png"]);
    third.releaseDone("own.png");
    expect(third.pendingReleases()).toEqual([]);
  });

  it("keeps a pending picture restricted to the conversation of its purged board until its release is done, across a restart", () => {
    const dir = folder();
    const first = open(dir);
    make(first, "b1", "tA");
    put(first, "b1", [{ ...sticky("i1"), type: "image", attachment: "own.png", alt: "", svg: undefined } as unknown as WhiteboardElement]);
    expect(first.purgeThread("tA")).toEqual(["own.png"]);
    expect(first.pendingReleases()).toEqual(["own.png"]);
    expect(first.usesAttachment("own.png")).toBe(false);
    expect(first.threadsUsingAttachment("own.png")).toEqual(["tA"]);
    first.close();
    stores.pop();
    const second = open(dir);
    expect(second.threadsUsingAttachment("own.png")).toEqual(["tA"]);
    second.releaseDone("own.png");
    expect(second.pendingReleases()).toEqual([]);
    expect(second.threadsUsingAttachment("own.png")).toEqual([]);
  });

  it("records the conversation of a board that the 30-day sweep purges", () => {
    const dir = folder();
    const first = open(dir);
    make(first, "b1", "tB");
    put(first, "b1", [{ ...sticky("i1"), type: "image", attachment: "own.png", alt: "", svg: undefined } as unknown as WhiteboardElement]);
    first.remove("b1");
    first.close();
    stores.pop();
    clock += 31 * DAY;
    const second = open(dir);
    expect(second.pendingReleases()).toEqual(["own.png"]);
    expect(second.threadsUsingAttachment("own.png")).toEqual(["tB"]);
  });

  it("answers the changes after a seq: the elements that changed and the ids that went (AC-04)", () => {
    const store = open();
    make(store);
    put(store, "b1", [sticky("a"), sticky("b")]);
    put(store, "b1", [sticky("a", { rev: 2 }), sticky("c")]);
    put(store, "b1", [], ["b"]);
    expect(store.changes("b1", 3)).toMatchObject({ seq: 3, elements: [], removed: [] });
    const since1 = store.changes("b1", 1);
    expect(since1).toMatchObject({ seq: 3, removed: ["b"] });
    expect(since1 && "elements" in since1 && since1.elements.map((el) => el.id).sort()).toEqual(["a", "c"]);
    const since0 = store.changes("b1", 0);
    expect(since0 && "elements" in since0 && since0.elements.map((el) => el.id).sort()).toEqual(["a", "c"]);
    expect(store.changes("b1", 9)).toEqual({ seq: 3, resync: true });
    expect(store.changes("nope", 0)).toBeNull();
  });

  it("asks for a resync when the seq is older than the last 5,000 kept changes, and forgets older removals", () => {
    const store = open();
    make(store);
    put(store, "b1", [sticky("gone"), sticky("a")]);
    put(store, "b1", [], ["gone"]);
    for (let i = 0; i < WHITEBOARD_LIMITS.keptChanges + 5; i += 1) put(store, "b1", [sticky("a", { rev: i + 2 })]);
    const seq = store.summary("b1")!.seq;
    expect(store.changes("b1", 0)).toEqual({ seq, resync: true });
    expect(store.changes("b1", seq - WHITEBOARD_LIMITS.keptChanges - 1)).toEqual({ seq, resync: true });
    const edge = store.changes("b1", seq - WHITEBOARD_LIMITS.keptChanges);
    expect(edge && "elements" in edge && edge.removed).toEqual([]);
    expect(edge && "elements" in edge && edge.elements.map((el) => el.id)).toEqual(["a"]);
  });

  it("keeps the board fields, the page counts and the highest e number across a reopen", () => {
    const dir = folder();
    const store = open(dir);
    make(store);
    store.commit("b1", { upserts: [sticky("e4"), sticky("x", { page: "p2" })], removed: [], nextE: 5, pages: [{ id: "p1", name: "One", at: 1 }, { id: "p2", name: "Two", at: 2 }], brand: { name: "Acme", colors: { brand: "#112233" } }, title: "Renamed", now: now() });
    store.close();
    stores.pop();
    const again = open(dir);
    const state = again.state("b1")!;
    expect(state.nextE).toBe(5);
    expect(state.pageCounts).toEqual(new Map([["p1", 1], ["p2", 1]]));
    expect(state.summary).toMatchObject({ title: "Renamed", seq: 1, elementCount: 2, brand: { name: "Acme" }, createdBy: PERSON });
    expect(state.summary.pages.map((page) => page.name)).toEqual(["One", "Two"]);
    expect(again.pageElements("b1", "p2").map((el) => el.id)).toEqual(["x"]);
  });

  it("returns a page's elements lowest z first, from memory and from the file", () => {
    const dir = folder();
    const store = open(dir);
    make(store);
    put(store, "b1", [sticky("c", { z: "a2" }), sticky("a", { z: "a0" }), sticky("b", { z: "a1" }), sticky("other", { page: "p2", z: "a0" })]);
    expect(store.pageElements("b1", "p1").map((el) => el.id)).toEqual(["a", "b", "c"]);
    store.close();
    stores.pop();
    const again = open(dir);
    expect(again.cached()).toEqual([]);
    expect(again.pageElements("b1", "p1").map((el) => el.id)).toEqual(["a", "b", "c"]);
    expect(again.cached()).toEqual([]);
  });

  it("keeps at most 8 boards in memory and reads the others from the file (AC-56)", () => {
    const store = open(folder());
    for (let i = 0; i < 12; i += 1) {
      make(store, `b${i}`, `t${i}`);
      put(store, `b${i}`, [sticky("a"), sticky("b")]);
    }
    expect(store.cached()).toHaveLength(8);
    expect(store.cached()).toEqual(Array.from({ length: 8 }, (_, i) => `b${i + 4}`));
    expect(store.cached()).not.toContain("b0");
    expect(store.pageElements("b0", "p1").map((el) => el.id)).toEqual(["a", "b"]);
    expect(store.cached()).not.toContain("b0");
    expect(store.state("b0")!.elements.size).toBe(2);
    expect(store.cached()).toHaveLength(8);
    expect(store.cached()).toContain("b0");
    store.state("b5");
    expect(store.cached().at(-1)).toBe("b5");
  });

  it("changes nothing in memory or in the file when a commit fails", () => {
    const store = open();
    make(store);
    put(store, "b1", [sticky("a")]);
    const bad = { ...sticky("b"), json: undefined, toJSON: () => { throw new Error("boom"); } } as unknown as WhiteboardElement;
    expect(() => put(store, "b1", [sticky("a", { rev: 2 }), bad])).toThrow("boom");
    expect(store.state("b1")!.elements.get("a")!.rev).toBe(1);
    expect(store.summary("b1")!.seq).toBe(1);
    expect(store.pageElements("b1", "p1")).toHaveLength(1);
    const next = put(store, "b1", [sticky("a", { rev: 2 })]);
    expect(next.seq).toBe(2);
  });

  it("records a write with the elements as they were and marks it undone", () => {
    const store = open();
    make(store);
    store.commit("b1", { upserts: [sticky("a")], removed: [], now: now(), write: { writeId: "w1", author: BOT, before: [{ id: "a", prior: null }], revs: { a: 1 } } });
    expect(store.write("w1")).toMatchObject({ boardId: "b1", seq: 1, author: BOT, revs: { a: 1 }, undone: false, before: [{ id: "a", prior: null }] });
    store.markUndone("w1");
    expect(store.write("w1")?.undone).toBe(true);
    expect(store.write("none")).toBeNull();
  });

  it("brings an id back after a removal without reporting it as removed", () => {
    const store = open();
    make(store);
    put(store, "b1", [sticky("a")]);
    put(store, "b1", [], ["a"]);
    store.commit("b1", { upserts: [sticky("a", { rev: 2 })], removed: [], reviving: true, now: now() });
    const changes = store.changes("b1", 1);
    expect(changes && "removed" in changes && changes.removed).toEqual([]);
  });

  describe("pictures and conversations", () => {
    const picture = (id: string, name: string, extra: Record<string, unknown> = {}) => sticky(id, { type: "image", attachment: name, alt: "", ...extra });

    it("finds the conversations of the boards that hold a picture, through an upload note, an element or a deleted board", () => {
      const store = open();
      make(store, "b1", "t1");
      make(store, "b2", "t2");
      make(store, "b3", "t3");
      store.allowAttachment("b1", "noted.png");
      put(store, "b2", [picture("e1", "placed.png")]);
      store.allowAttachment("b3", "both.png");
      put(store, "b1", [picture("e2", "both.png")]);
      store.remove("b3");
      expect(store.threadsUsingAttachment("noted.png")).toEqual(["t1"]);
      expect(store.threadsUsingAttachment("placed.png")).toEqual(["t2"]);
      expect(store.threadsUsingAttachment("both.png").sort()).toEqual(["t1", "t3"]);
      expect(store.threadsUsingAttachment("unknown.png")).toEqual([]);
    });

    it("removes every board of a conversation, deleted ones too, and returns the pictures that no other board holds", () => {
      const dir = folder();
      const store = open(dir);
      make(store, "b1", "t1");
      make(store, "b2", "t1");
      make(store, "b3", "t2");
      put(store, "b1", [sticky("a"), picture("p", "own.png")]);
      put(store, "b2", [picture("q", "shared.png"), picture("r", "own.png")]);
      put(store, "b3", [picture("s", "shared.png"), sticky("c")]);
      store.remove("b2");
      expect(store.purgeThread("t1").sort()).toEqual(["own.png"]);
      const raw = new DatabaseSync(join(dir, "whiteboards.db"), { readOnly: true });
      for (const table of ["elements", "tombstones", "writes", "board_attachments"]) {
        expect(raw.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE board_id IN ('b1', 'b2')`).get(), table).toEqual({ n: 0 });
      }
      expect(raw.prepare("SELECT id FROM boards ORDER BY id").all()).toEqual([{ id: "b3" }]);
      expect(store.summary("b1", true)).toBeNull();
      expect(store.summary("b2", true)).toBeNull();
      expect(store.state("b3")!.elements.size).toBe(2);
      expect(store.threadsUsingAttachment("shared.png")).toEqual(["t2"]);
      expect(store.purgeThread("t1")).toEqual([]);
    });
  });
});
