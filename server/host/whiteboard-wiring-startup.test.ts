import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WhiteboardAuthor } from "../../shared/whiteboard.ts";
import type { VisibleSet } from "../bot-visibility.ts";
import { createWhiteboards, type WhiteboardWiringDeps } from "./whiteboard-wiring.ts";

const state = vi.hoisted(() => ({ dir: "", referenced: new Map<string, string[]>() }));

vi.mock("../message-db.ts", () => ({
  threadsReferencing: (name: string) => state.referenced.get(name) ?? [],
  threadCarriesAttachment: () => false,
}));
vi.mock("../attachments.ts", async () => {
  const { rmSync: remove } = await import("node:fs");
  return {
    get ATTACHMENTS_DIR() { return `${state.dir}/attachments`; },
    deleteAttachment: (path: string) => { remove(path, { force: true }); return true; },
  };
});

const PERSON: WhiteboardAuthor = { kind: "person", id: "p_rama" };
const DAY = 24 * 60 * 60 * 1000;
const START = 1_800_000_000_000;

describe("whiteboard picture release while the server starts", () => {
  let wired: ReturnType<typeof createWhiteboards> | undefined;
  const picture = (name: string) => join(state.dir, "attachments", name);
  const depsOf = (kept: () => ReadonlySet<string> | null): WhiteboardWiringDeps => ({
    dataDir: state.dir,
    store: { botByThread: () => null, groupByThread: () => undefined, bot: () => null, appendMessage: () => ({}) as never, patchMessage: () => null, messagesFor: () => [] },
    emit: () => {},
    visible: () => ({ thread: () => true, level: () => "chat" }) as unknown as VisibleSet,
    person: () => "p_rama",
    kept,
  });
  const open = (kept: () => ReadonlySet<string> | null) => {
    wired = createWhiteboards(depsOf(kept));
    return wired;
  };
  const close = () => {
    wired?.host.close();
    wired = undefined;
  };
  const bringIn = (names: string[], threadId = "t1") => {
    const id = wired!.host.create({ threadId, creator: PERSON }).id;
    const ops = names.map((attachment) => ({ op: "add", element: { type: "image", x: 0, y: 0, w: 50, h: 50, alt: "", attachment } }));
    const out = wired!.host.write(id, { ops }, PERSON, { attachmentOk: () => true });
    if (!out.ok) throw new Error(JSON.stringify(out.refused));
    return id;
  };
  /** Seeds a deleted board that is 31 days old, then closes the server. */
  const seedExpired = (names: string[], also?: (wired: ReturnType<typeof createWhiteboards>) => void) => {
    open(() => new Set());
    for (const name of names) writeFileSync(picture(name), "x");
    wired!.host.remove(bringIn(names));
    also?.(wired!);
    close();
    vi.setSystemTime(START + 31 * DAY);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    state.dir = mkdtempSync(join(tmpdir(), "wb-start-"));
    mkdirSync(join(state.dir, "attachments"));
    state.referenced.clear();
  });
  afterEach(() => {
    close();
    vi.useRealTimers();
    rmSync(state.dir, { recursive: true, force: true });
  });

  it("does not throw when the file inventory is not declared yet, and keeps the release pending", () => {
    seedExpired(["own.png"]);
    const early = (): ReadonlySet<string> => { throw new ReferenceError("Cannot access 'keptAttachments' before initialization"); };
    expect(() => open(early)).not.toThrow();
    vi.advanceTimersByTime(0);
    expect(existsSync(picture("own.png"))).toBe(true);
    expect(wired!.host.store.pendingReleases()).toEqual(["own.png"]);
    vi.advanceTimersByTime(20_000);
    expect(existsSync(picture("own.png"))).toBe(true);
  });

  it("releases the picture once the inventory is ready", () => {
    seedExpired(["own.png"]);
    let ready = false;
    open(() => (ready ? new Set() : null));
    vi.advanceTimersByTime(12_000);
    expect(existsSync(picture("own.png"))).toBe(true);
    ready = true;
    vi.advanceTimersByTime(5_000);
    expect(existsSync(picture("own.png"))).toBe(false);
    expect(wired!.host.store.pendingReleases()).toEqual([]);
  });

  it("never deletes a picture that a message, the inventory or another board holds, and clears its pending release", () => {
    seedExpired(["by-message.png", "in-inventory.png", "on-board.png", "on-deleted-board.png", "free.png"], (first) => {
      bringIn(["on-board.png"], "t2");
      vi.setSystemTime(START + 20 * DAY);
      first.host.remove(bringIn(["on-deleted-board.png"], "t3"));
    });
    state.referenced.set("by-message.png", ["t9"]);
    open(() => new Set(["in-inventory.png"]));
    vi.advanceTimersByTime(0);
    expect(["by-message.png", "in-inventory.png", "on-board.png", "on-deleted-board.png", "free.png"].map((name) => existsSync(picture(name)))).toEqual([true, true, true, true, false]);
    expect(wired!.host.store.pendingReleases()).toEqual([]);
  });

  it("keeps a picture that a board took in after the purge, and clears the pending release", () => {
    seedExpired(["late.png"]);
    let ready = false;
    open(() => (ready ? new Set() : null));
    vi.advanceTimersByTime(0);
    bringIn(["late.png"], "t4");
    ready = true;
    vi.advanceTimersByTime(5_000);
    expect(existsSync(picture("late.png"))).toBe(true);
    expect(wired!.host.store.pendingReleases()).toEqual([]);
  });

  it("keeps a pending release across a restart that happens before the inventory is ready", () => {
    seedExpired(["own.png"]);
    open(() => null);
    vi.advanceTimersByTime(0);
    expect(wired!.host.store.pendingReleases()).toEqual(["own.png"]);
    close();
    open(() => null);
    vi.advanceTimersByTime(6_000);
    expect(wired!.host.store.pendingReleases()).toEqual(["own.png"]);
    close();
    open(() => new Set());
    vi.advanceTimersByTime(0);
    expect(existsSync(picture("own.png"))).toBe(false);
    expect(wired!.host.store.pendingReleases()).toEqual([]);
  });

  it("does not throw when a deleted conversation is removed before the inventory exists", async () => {
    open(() => new Set());
    writeFileSync(picture("own.png"), "x");
    bringIn(["own.png"], "t1");
    close();
    vi.resetModules();
    const fresh = await import("./whiteboard-wiring.ts");
    fresh.dropWhiteboardsOf("t1");
    const early = (): ReadonlySet<string> => { throw new ReferenceError("early"); };
    let first: ReturnType<typeof createWhiteboards> | undefined;
    expect(() => { first = fresh.createWhiteboards(depsOf(early)); }).not.toThrow();
    vi.advanceTimersByTime(0);
    expect(existsSync(picture("own.png"))).toBe(true);
    expect(first!.host.store.pendingReleases()).toEqual(["own.png"]);
    first!.host.close();
    const second = fresh.createWhiteboards(depsOf(() => new Set()));
    vi.advanceTimersByTime(0);
    expect(existsSync(picture("own.png"))).toBe(false);
    second.host.close();
  });
});
