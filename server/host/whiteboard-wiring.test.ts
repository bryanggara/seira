import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WhiteboardAuthor } from "../../shared/whiteboard.ts";
import type { VisibleSet } from "../bot-visibility.ts";
import { boardThreadsOf, createWhiteboards, dropWhiteboardsOf } from "./whiteboard-wiring.ts";

const referenced = vi.hoisted(() => new Map<string, string[]>());
const deleted = vi.hoisted((): string[] => []);

vi.mock("../message-db.ts", () => ({
  threadsReferencing: (name: string) => referenced.get(name) ?? [],
  threadCarriesAttachment: () => false,
}));
vi.mock("../attachments.ts", () => ({ ATTACHMENTS_DIR: "/attachments", deleteAttachment: (path: string) => { deleted.push(path); return true; } }));

const PERSON: WhiteboardAuthor = { kind: "person", id: "p_rama" };
const DAY = 24 * 60 * 60 * 1000;

describe("the whiteboard wiring", () => {
  let kept: Set<string> | null;
  let wired: ReturnType<typeof createWhiteboards>;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
    referenced.clear();
    deleted.length = 0;
    kept = new Set();
    wired = createWhiteboards({
      dataDir: ":memory:",
      store: { botByThread: () => ({ id: "bot-1" }) as never, groupByThread: () => undefined, bot: () => null, appendMessage: () => ({}) as never, patchMessage: () => null, messagesFor: () => [] },
      emit: () => {},
      visible: () => ({ thread: () => true, level: () => "chat" }) as unknown as VisibleSet,
      person: () => "p_rama",
      kept: () => kept,
    });
  });
  afterEach(() => {
    wired.host.close();
    vi.useRealTimers();
  });

  const bringIn = (names: string[], threadId = "t1") => {
    const id = wired.host.create({ threadId, creator: PERSON }).id;
    const ops = names.map((attachment) => ({ op: "add", element: { type: "image", x: 0, y: 0, w: 50, h: 50, alt: "", attachment } }));
    const out = wired.host.write(id, { ops }, PERSON, { attachmentOk: () => true });
    if (!out.ok) throw new Error(JSON.stringify(out.refused));
    return id;
  };
  const purge = (id: string) => {
    wired.host.remove(id);
    vi.advanceTimersByTime(31 * DAY);
    wired.host.store.sweep();
    vi.advanceTimersByTime(0);
  };

  it("knows a picture that a board shows, a deleted board that can still come back included", () => {
    const id = bringIn(["shown.png"]);
    expect(wired.host.usesAttachment("shown.png")).toBe(true);
    expect(wired.host.usesAttachment("other.png")).toBe(false);
    wired.host.remove(id);
    expect(wired.host.usesAttachment("shown.png")).toBe(true);
    expect(wired.attachments()).toContain("shown.png");
    vi.advanceTimersByTime(31 * DAY);
    wired.host.store.sweep();
    expect(wired.host.usesAttachment("shown.png")).toBe(false);
  });

  it("deletes a picture that only the purged board brought in", () => {
    purge(bringIn(["own.png"]));
    expect(deleted).toEqual(["/attachments/own.png"]);
  });

  it("never deletes a kept file or a file that a message still shows", () => {
    kept = new Set(["avatar.png"]);
    referenced.set("shown.png", ["t9"]);
    purge(bringIn(["avatar.png", "shown.png", "own.png"]));
    expect(deleted).toEqual(["/attachments/own.png"]);
  });

  it("deletes nothing while the kept set is not ready", () => {
    kept = null;
    purge(bringIn(["own.png"]));
    expect(deleted).toEqual([]);
  });

  it("keeps a picture that another board still holds", () => {
    const first = bringIn(["both.png"]);
    bringIn(["both.png"]);
    purge(first);
    expect(deleted).toEqual([]);
  });

  describe("when a conversation is deleted", () => {
    it("removes its boards and releases a picture that only those boards held", () => {
      const frames: unknown[] = [];
      wired.host.close();
      wired = createWhiteboards({
        dataDir: ":memory:",
        store: { botByThread: () => ({ id: "bot-1" }) as never, groupByThread: () => undefined, bot: () => null, appendMessage: () => ({}) as never, patchMessage: () => null, messagesFor: () => [] },
        emit: (frame) => frames.push(frame),
        visible: () => ({ thread: () => true, level: () => "chat" }) as unknown as VisibleSet,
        person: () => "p_rama",
        kept: () => kept,
      });
      const first = bringIn(["own.png", "shared.png"], "t1");
      bringIn(["shared.png"], "t2");
      const gone = bringIn(["by-message.png", "kept.png"], "t1");
      wired.host.remove(gone);
      kept = new Set(["kept.png"]);
      referenced.set("by-message.png", ["t9"]);
      frames.length = 0;
      expect(boardThreadsOf("own.png")).toEqual(["t1"]);
      dropWhiteboardsOf("t1");
      vi.advanceTimersByTime(0);
      expect(wired.host.list("t1")).toEqual([]);
      expect(wired.host.summary(first)).toBeNull();
      expect(wired.host.store.summary(gone, true)).toBeNull();
      expect(frames).toEqual([{ kind: "whiteboard.deleted", boardId: first, threadId: "t1" }]);
      expect(deleted).toEqual(["/attachments/own.png"]);
      expect(wired.host.usesAttachment("shared.png")).toBe(true);
      expect(boardThreadsOf("own.png")).toEqual([]);
      expect(wired.host.list("t2")).toHaveLength(1);
    });
  });
});
