import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { WhiteboardAuthor } from "../shared/whiteboard.ts";
import { createWhiteboardHost, type WhiteboardHost } from "./host/whiteboard-host.ts";
import { openPageBlock, openWhiteboardView } from "./open-page.ts";

const PERSON: WhiteboardAuthor = { kind: "person", id: "p_rama" };
const store = { messagesFor: () => [] };

describe("openPageBlock with a whiteboard", () => {
  let host: WhiteboardHost;
  let boardId: string;
  beforeEach(() => {
    host = createWhiteboardHost({ dataDir: ":memory:", emit: () => undefined });
    boardId = host.create({ threadId: "t1", title: "Launch plan", creator: PERSON }).id;
    const out = host.write(boardId, { ops: [
      { op: "add", element: { id: "a", type: "sticky", x: 0, y: 0, w: 100, h: 80, text: "Ship it", color: "yellow" } },
      { op: "add", element: { id: "b", type: "sticky", x: 200, y: 0, w: 100, h: 80, text: "Test it", color: "blue" } },
    ] }, PERSON);
    expect(out.ok).toBe(true);
  });
  afterEach(() => host.close());

  it("describes the open board and the selected elements inside a records block", () => {
    const block = openPageBlock(store, "t1", { whiteboard: { boardId, page: "p1", seq: 1, selected: ["b", "a"] } }, host);
    expect(block).toContain(`Board id "${boardId}", page id "p1", change number 1.`);
    expect(block).toContain("Selected elements, newest last: b, a.");
    expect(block).toContain("[Records from the open whiteboard's text.");
    expect(block).toContain('Board "Launch plan", page "Page 1".');
    expect(block).toMatch(/a sticky @0,0 100x80 yellow "Ship it"/);
    expect(block).toMatch(/b sticky @200,0 100x80 blue "Test it"/);
    expect(block).toContain("[end of records]");
  });

  it("says when the board changed after the person looked, and when nothing is selected", () => {
    const block = openPageBlock(store, "t1", { whiteboard: { boardId, page: "p1", seq: 0 } }, host) as string;
    expect(block).toContain("the person saw 0");
    expect(block).toContain("Nothing was selected.");
  });

  it("returns null for a board that is gone, in another conversation or missing a page", () => {
    expect(openPageBlock(store, "t2", { whiteboard: { boardId, page: "p1", seq: 1 } }, host)).toBeNull();
    expect(openPageBlock(store, "t1", { whiteboard: { boardId, page: "nope", seq: 1 } }, host)).toBeNull();
    expect(openPageBlock(store, "t1", { whiteboard: { boardId: "gone", page: "p1", seq: 1 } }, host)).toBeNull();
    host.remove(boardId);
    expect(openPageBlock(store, "t1", { whiteboard: { boardId, page: "p1", seq: 1 } }, host)).toBeNull();
    expect(openWhiteboardView(host, "t1", { whiteboard: { boardId, page: "p1", seq: 1 } })).toBeNull();
  });

  it("refuses a malformed whiteboard value", () => {
    const bad = (whiteboard: unknown) => openPageBlock(store, "t1", { whiteboard }, host);
    expect(bad({ boardId, page: "p1", seq: -1 })).toBe(false);
    expect(bad({ boardId, page: "p1", seq: 1, extra: 1 })).toBe(false);
    expect(bad({ boardId: "bad id!", page: "p1", seq: 1 })).toBe(false);
    expect(bad({ boardId, page: "p1", seq: 1, selected: Array.from({ length: 21 }, (_, i) => `e${i}`) })).toBe(false);
    expect(openPageBlock(store, "t1", { whiteboard: { boardId, page: "p1", seq: 1 }, appId: "x" }, host)).toBe(false);
  });

  it("keeps the view with the selection of the message", () => {
    expect(openWhiteboardView(host, "t1", { whiteboard: { boardId, page: "p1", seq: 1, selected: ["a", "a", "b"] } })).toEqual({ boardId, page: "p1", seq: 1, selected: ["a", "b"] });
  });
});
