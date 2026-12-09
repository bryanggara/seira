// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Whiteboard, WhiteboardClaim, WhiteboardElement, WhiteboardFrame } from "../../shared/whiteboard";

const fixture = vi.hoisted(() => ({
  api: vi.fn(async (..._args: unknown[]) => ({}) as unknown),
  listeners: new Set<{ onFrame: (frame: unknown) => void; onMissedFrames?: () => void }>(),
}));
vi.mock("@/state/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/state/api")>(),
  api: (...args: unknown[]) => fixture.api(...args),
}));
vi.mock("@/lib/live-events", () => ({
  listenLiveFrames: (listener: { onFrame: (frame: unknown) => void; onMissedFrames?: () => void }) => {
    fixture.listeners.add(listener);
    return () => { fixture.listeners.delete(listener); };
  },
}));

const { ApiError } = await import("@/state/api");
const { acquireWhiteboard, applyWhiteboardFrame, noteWhiteboardTyping, resetWhiteboardsForTest, whiteboardView, writeWhiteboard } = await import("./whiteboards");

const sticky = (id: string, extra: Partial<WhiteboardElement> = {}, rev = 1): WhiteboardElement => ({
  id, page: "p1", z: "V", rev, by: { kind: "person", id: "ana" }, updatedAt: 1, type: "sticky", x: 0, y: 0, w: 200, h: 160, text: id, color: "yellow", ...extra,
} as WhiteboardElement);

const summary = (seq: number) => ({
  id: "wb1", threadId: "t1", title: "Plan", pages: [{ id: "p1", name: "Page 1", at: 0 }], seq, elementCount: 0,
  createdBy: { kind: "person" as const, id: "ana" }, createdAt: 1, updatedAt: 1,
});
const board = (seq: number, elements: WhiteboardElement[], claims: WhiteboardClaim[] = []): Whiteboard & { claims: WhiteboardClaim[] } =>
  ({ ...summary(seq), page: "p1", elements, claims });
const changed = (seq: number, extra: Partial<Extract<WhiteboardFrame, { kind: "whiteboard.changed" }>> = {}): WhiteboardFrame =>
  ({ kind: "whiteboard.changed", boardId: "wb1", threadId: "t1", boardSeq: seq, ...extra });

function serve(routes: Record<string, (init?: RequestInit) => unknown>) {
  fixture.api.mockImplementation(async (path: unknown, init?: unknown) => {
    const key = Object.keys(routes).find((candidate) => String(path).startsWith(candidate));
    if (!key) throw new Error(`unexpected request ${String(path)}`);
    return routes[key]!(init as RequestInit | undefined);
  });
}
const calls = (prefix: string) => fixture.api.mock.calls.filter(([path]) => String(path).startsWith(prefix));
const ids = (id = "wb1") => [...whiteboardView(id).elements.keys()].sort();

beforeEach(() => {
  fixture.api.mockReset();
  fixture.listeners.clear();
  resetWhiteboardsForTest();
});
afterEach(() => {
  resetWhiteboardsForTest();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("whiteboard state", () => {
  it("runs no request, timer or listener until a whiteboard is open, and none after the last one closes", async () => {
    const timer = vi.spyOn(globalThis, "setTimeout");
    const frame = vi.spyOn(globalThis, "requestAnimationFrame");
    const windowListener = vi.spyOn(window, "addEventListener");
    expect(fixture.listeners.size).toBe(0);
    expect(fixture.api).not.toHaveBeenCalled();

    serve({ "/api/whiteboards/wb1": () => board(3, [sticky("a")]) });
    const release = acquireWhiteboard("wb1");
    expect(fixture.listeners.size).toBe(1);
    await vi.waitFor(() => expect(whiteboardView("wb1").status).toBe("ready"));
    expect(timer.mock.calls.filter(([callback]) => (callback as { name?: string }).name !== "NOOP")).toEqual([]);
    expect(frame).not.toHaveBeenCalled();
    expect(windowListener).not.toHaveBeenCalled();

    release();
    expect(fixture.listeners.size).toBe(0);
    expect(whiteboardView("wb1").status).toBe("loading");
  });

  it("applies the next frame as it is and fills a gap once, then shows what the server shows (AC-12)", async () => {
    serve({
      "/api/whiteboards/wb1/changes": () => ({ seq: 9, elements: [sticky("c", {}, 1), sticky("a", { text: "late" }, 2)], removed: ["b"] }),
      "/api/whiteboards/wb1": () => board(5, [sticky("a"), sticky("b")]),
    });
    acquireWhiteboard("wb1");
    await vi.waitFor(() => expect(whiteboardView("wb1").seq).toBe(5));

    applyWhiteboardFrame(changed(6, { elements: [sticky("d")], removed: [] }));
    expect(ids()).toEqual(["a", "b", "d"]);
    expect(calls("/api/whiteboards/wb1/changes")).toHaveLength(0);

    applyWhiteboardFrame(changed(8, { elements: [sticky("x")], removed: [] }));
    applyWhiteboardFrame(changed(9, { elements: [sticky("y")], removed: [] }));
    await vi.waitFor(() => expect(whiteboardView("wb1").seq).toBe(9));
    expect(calls("/api/whiteboards/wb1/changes")).toHaveLength(1);
    expect(String(calls("/api/whiteboards/wb1/changes")[0]![0])).toContain("since=6");
    expect(ids()).toEqual(["a", "c", "d"]);
    expect((whiteboardView("wb1").elements.get("a") as { text: string }).text).toBe("late");
  });

  it("fills from the changes route when a frame is too large to carry its elements, and when frames were missed", async () => {
    serve({
      "/api/whiteboards/wb1/changes": () => ({ seq: 4, elements: [sticky("n")], removed: [] }),
      "/api/whiteboards/wb1": () => board(3, [sticky("a")]),
    });
    acquireWhiteboard("wb1");
    await vi.waitFor(() => expect(whiteboardView("wb1").seq).toBe(3));
    applyWhiteboardFrame(changed(4));
    await vi.waitFor(() => expect(whiteboardView("wb1").seq).toBe(4));
    expect(ids()).toEqual(["a", "n"]);

    for (const listener of fixture.listeners) listener.onMissedFrames?.();
    await vi.waitFor(() => expect(calls("/api/whiteboards/wb1/changes")).toHaveLength(2));
  });

  it("loads the board again when the changes are older than the server keeps", async () => {
    let loads = 0;
    serve({
      "/api/whiteboards/wb1/changes": () => ({ seq: 40, resync: true }),
      "/api/whiteboards/wb1": () => (++loads === 1 ? board(3, [sticky("a")]) : board(40, [sticky("z")])),
    });
    acquireWhiteboard("wb1");
    await vi.waitFor(() => expect(whiteboardView("wb1").seq).toBe(3));
    applyWhiteboardFrame(changed(10));
    await vi.waitFor(() => expect(whiteboardView("wb1").seq).toBe(40));
    expect(ids()).toEqual(["z"]);
  });

  it("takes the title and pages from a frame that carries only the board", async () => {
    serve({ "/api/whiteboards/wb1": () => board(3, []) });
    acquireWhiteboard("wb1");
    await vi.waitFor(() => expect(whiteboardView("wb1").status).toBe("ready"));
    applyWhiteboardFrame(changed(3, { board: { ...summary(3), title: "Renamed" } }));
    expect(whiteboardView("wb1").summary?.title).toBe("Renamed");
    expect(calls("/api/whiteboards/wb1/changes")).toHaveLength(0);
  });

  it("keeps a bot's claim until it ends or expires, and marks bot changes for 2 seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    serve({ "/api/whiteboards/wb1": () => board(1, [sticky("a")]) });
    acquireWhiteboard("wb1");
    await vi.waitFor(() => expect(whiteboardView("wb1").status).toBe("ready"));

    const claim: WhiteboardClaim = { botId: "rai", page: "p1", area: { x: 0, y: 0, w: 100, h: 100 }, expiresAt: Date.now() + 120_000 };
    applyWhiteboardFrame({ kind: "whiteboard.claim", boardId: "wb1", threadId: "t1", botId: "rai", claim });
    expect(whiteboardView("wb1").claims).toEqual([claim]);

    applyWhiteboardFrame(changed(2, { elements: [sticky("a", { by: { kind: "bot", id: "rai" } }, 2)], removed: [] }));
    expect(whiteboardView("wb1").marks).toEqual({ a: "rai" });
    vi.advanceTimersByTime(1_999);
    expect(whiteboardView("wb1").marks).toEqual({ a: "rai" });
    vi.advanceTimersByTime(2);
    expect(whiteboardView("wb1").marks).toEqual({});

    vi.advanceTimersByTime(120_000);
    expect(whiteboardView("wb1").claims).toEqual([]);

    applyWhiteboardFrame({ kind: "whiteboard.claim", boardId: "wb1", threadId: "t1", botId: "rai", claim: { ...claim, expiresAt: Date.now() + 120_000 } });
    applyWhiteboardFrame({ kind: "whiteboard.claim", boardId: "wb1", threadId: "t1", botId: "rai", claim: null });
    expect(whiteboardView("wb1").claims).toEqual([]);
  });

  it("shows a write at once, sends it as one request with the stored revs, and keeps the revs it gets back", async () => {
    serve({
      "/api/whiteboards/wb1/write": () => ({ writeId: "w", seq: 2, revs: { a: 2 }, added: [], changed: ["a"], removed: [], issues: [], moreIssues: 0 }),
      "/api/whiteboards/wb1": () => board(1, [sticky("a")]),
    });
    acquireWhiteboard("wb1");
    await vi.waitFor(() => expect(whiteboardView("wb1").status).toBe("ready"));
    const outcome = writeWhiteboard("wb1", [{ op: "update", id: "a", set: { x: 40 } }]);
    expect((whiteboardView("wb1").elements.get("a") as { x: number }).x).toBe(40);
    expect((await outcome).ok).toBe(true);
    expect(calls("/api/whiteboards/wb1/write")).toHaveLength(1);
    const sent = JSON.parse((calls("/api/whiteboards/wb1/write")[0]![1] as RequestInit).body as string);
    expect(sent).toEqual({ ops: [{ op: "update", id: "a", set: { x: 40 }, ifRev: 1 }] });
    expect(whiteboardView("wb1").elements.get("a")!.rev).toBe(2);
  });

  it("shows the server state again, shows one note and asks for the changes when the server refuses a write", async () => {
    const stored = sticky("a", { text: "bot's" }, 4);
    serve({
      "/api/whiteboards/wb1/write": () => { throw new ApiError("changed", 409, { refused: [{ index: 0, id: "a", code: "whiteboard_changed", message: "changed", stored }] }); },
      "/api/whiteboards/wb1/changes": () => ({ seq: 2, elements: [sticky("a", { text: "bot's" }, 2)], removed: [] }),
      "/api/whiteboards/wb1": () => board(1, [sticky("a")]),
    });
    acquireWhiteboard("wb1");
    await vi.waitFor(() => expect(whiteboardView("wb1").status).toBe("ready"));
    const outcome = await writeWhiteboard("wb1", [{ op: "update", id: "a", set: { x: 40 } }]);
    expect(outcome.ok).toBe(false);
    expect(whiteboardView("wb1").note).toBe("refused");
    await vi.waitFor(() => expect(whiteboardView("wb1").elements.get("a")).toEqual(sticky("a", { text: "bot's" }, 2)));
    expect(calls("/api/whiteboards/wb1/changes?since=1")).toHaveLength(1);
  });

  it("marks the whiteboard read-only when the server says the person may only look", async () => {
    serve({
      "/api/whiteboards/wb1/write": () => { throw new ApiError("read only", 403, { code: "whiteboard_read_only" }); },
      "/api/whiteboards/wb1": () => board(1, [sticky("a")]),
    });
    acquireWhiteboard("wb1");
    await vi.waitFor(() => expect(whiteboardView("wb1").status).toBe("ready"));
    await writeWhiteboard("wb1", [{ op: "delete", id: "a" }]);
    expect(whiteboardView("wb1").readOnly).toBe(true);
    expect(ids()).toEqual(["a"]);
  });

  it("tells the server about typing at most once every 10 seconds", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    serve({ "/api/whiteboards/wb1/typing": () => ({ ok: true }), "/api/whiteboards/wb1": () => board(1, [sticky("a")]) });
    acquireWhiteboard("wb1");
    await vi.waitFor(() => expect(whiteboardView("wb1").status).toBe("ready"));
    noteWhiteboardTyping("wb1", "a");
    noteWhiteboardTyping("wb1", "a");
    vi.setSystemTime(Date.now() + 9_000);
    noteWhiteboardTyping("wb1", "a");
    expect(calls("/api/whiteboards/wb1/typing")).toHaveLength(1);
    vi.setSystemTime(Date.now() + 2_000);
    noteWhiteboardTyping("wb1", "a");
    expect(calls("/api/whiteboards/wb1/typing")).toHaveLength(2);
  });
});
