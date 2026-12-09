// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => vi.fn(async (_path: string, _init?: RequestInit): Promise<unknown> => ({})));
vi.mock("@/state/api", () => ({ api }));

import { cancelPendingFresh, deferStartFresh, flushAllPendingFresh, flushPendingFresh, hasPendingFresh, StartFreshFailed, whenFreshSent } from "./pending-fresh";

const defer = (threadId: string, onError = vi.fn(), botId = "meti") => deferStartFresh({ botId, threadId, delayMs: 8000, onError });
const used = new Set<string>();
let next = 0;
const thread = () => {
  const id = `t${++next}`;
  used.add(id);
  return id;
};
const later = () => {
  let settle!: { resolve: () => void; reject: (error: Error) => void };
  const answer = new Promise<unknown>((resolve, reject) => { settle = { resolve: () => resolve({}), reject }; });
  api.mockImplementationOnce(() => answer);
  return settle;
};
const outcome = (promise: Promise<void>) => {
  const seen: { state: "waiting" | "done" | "failed"; error?: unknown } = { state: "waiting" };
  promise.then(() => { seen.state = "done"; }, (error: unknown) => { seen.state = "failed"; seen.error = error; });
  return seen;
};

beforeEach(() => {
  vi.useFakeTimers();
  api.mockClear();
});
afterEach(async () => {
  await flushAllPendingFresh();
  for (const id of used) await flushPendingFresh("meti", id).catch(() => {});
  used.clear();
  vi.useRealTimers();
});

describe("a start-fresh request held for Undo", () => {
  it("sends nothing before the delay and sends once after it", async () => {
    const t = thread();
    defer(t);
    await vi.advanceTimersByTimeAsync(7999);
    expect(api).not.toHaveBeenCalled();
    expect(hasPendingFresh("meti", t)).toBe(true);
    await vi.advanceTimersByTimeAsync(2);
    expect(api).toHaveBeenCalledTimes(1);
    expect(api).toHaveBeenCalledWith("/api/bots/meti/start-fresh", { method: "POST", body: JSON.stringify({ threadId: t }), keepalive: true });
    expect(hasPendingFresh("meti", t)).toBe(false);
  });

  it("sends nothing when it is cancelled", async () => {
    const t = thread();
    defer(t);
    expect(cancelPendingFresh("meti", t)).toBe(true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(api).not.toHaveBeenCalled();
    expect(cancelPendingFresh("meti", t)).toBe(false);
  });

  it("holds one request for a thread, however often it is asked", async () => {
    const t = thread();
    defer(t);
    defer(t);
    await vi.advanceTimersByTimeAsync(8001);
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("is sent at once by a message in the same thread, and not by a message in another", async () => {
    const t = thread();
    defer(t);
    await flushPendingFresh("meti", "other");
    await flushPendingFresh("atlas", t);
    await flushPendingFresh("meti", undefined);
    expect(api).not.toHaveBeenCalled();
    await flushPendingFresh("meti", t);
    expect(api).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("is sent when the page is hidden", async () => {
    defer(thread());
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    expect(api).toHaveBeenCalledTimes(1);
  });
});

describe("a message that waits for the thread to start fresh", () => {
  it("goes ahead only once the server has answered", async () => {
    const t = thread();
    const server = later();
    defer(t);
    const send = outcome(flushPendingFresh("meti", t));
    await vi.advanceTimersByTimeAsync(0);
    expect(api).toHaveBeenCalledTimes(1);
    expect(send.state).toBe("waiting");
    expect(hasPendingFresh("meti", t)).toBe(true);
    server.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(send.state).toBe("done");
    expect(hasPendingFresh("meti", t)).toBe(false);
  });

  it("waits for a request that the timer has already sent", async () => {
    const t = thread();
    const server = later();
    defer(t);
    await vi.advanceTimersByTimeAsync(8001);
    expect(api).toHaveBeenCalledTimes(1);
    const send = outcome(flushPendingFresh("meti", t));
    await vi.advanceTimersByTimeAsync(0);
    expect(send.state).toBe("waiting");
    server.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(send.state).toBe("done");
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("lets repeated sends share one request and all wait for it", async () => {
    const t = thread();
    const server = later();
    defer(t);
    const first = outcome(flushPendingFresh("meti", t));
    const second = outcome(flushPendingFresh("meti", t));
    await vi.advanceTimersByTimeAsync(0);
    expect([first.state, second.state]).toEqual(["waiting", "waiting"]);
    server.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect([first.state, second.state]).toEqual(["done", "done"]);
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("does not wait for another thread", async () => {
    const t = thread();
    const other = thread();
    const server = later();
    defer(t);
    const waiting = outcome(flushPendingFresh("meti", t));
    const send = outcome(flushPendingFresh("meti", other));
    await vi.advanceTimersByTimeAsync(0);
    expect(send.state).toBe("done");
    expect(waiting.state).toBe("waiting");
    server.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(waiting.state).toBe("done");
  });
});

describe("a start-fresh request that the server refuses", () => {
  it("fails every send that waited on it, without a second notice, and then lets the next send go ahead", async () => {
    const t = thread();
    const onError = vi.fn();
    const server = later();
    defer(t, onError);
    const first = outcome(flushPendingFresh("meti", t));
    const second = outcome(flushPendingFresh("meti", t));
    server.reject(new Error("busy"));
    await vi.advanceTimersByTimeAsync(0);
    expect([first.state, second.state]).toEqual(["failed", "failed"]);
    expect(first.error).toBeInstanceOf(StartFreshFailed);
    expect((first.error as Error).message).toBe("busy");
    expect(onError).not.toHaveBeenCalled();
    await expect(flushPendingFresh("meti", t)).resolves.toBeUndefined();
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("reports a failure nobody waited on, and stops the next send once", async () => {
    const t = thread();
    const onError = vi.fn();
    api.mockRejectedValueOnce(new Error("busy"));
    defer(t, onError);
    await vi.advanceTimersByTimeAsync(8001);
    expect(onError).toHaveBeenCalledWith("busy");
    expect(hasPendingFresh("meti", t)).toBe(false);
    await expect(flushPendingFresh("meti", t)).rejects.toBeInstanceOf(StartFreshFailed);
    await expect(flushPendingFresh("meti", t)).resolves.toBeUndefined();
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("can be asked again after it failed", async () => {
    const t = thread();
    api.mockRejectedValueOnce(new Error("busy"));
    defer(t);
    await vi.advanceTimersByTimeAsync(8001);
    defer(t);
    expect(hasPendingFresh("meti", t)).toBe(true);
    await flushPendingFresh("meti", t);
    expect(api).toHaveBeenCalledTimes(2);
  });

  it("leaves another thread alone", async () => {
    const t = thread();
    const other = thread();
    api.mockRejectedValueOnce(new Error("busy"));
    defer(t);
    await vi.advanceTimersByTimeAsync(8001);
    await expect(flushPendingFresh("meti", other)).resolves.toBeUndefined();
  });
});

describe("the end of the Undo window", () => {
  it("comes when a message sends the held request early, and not before", async () => {
    const t = thread();
    defer(t);
    const sent = vi.fn();
    whenFreshSent("meti", t, sent);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).not.toHaveBeenCalled();
    await flushPendingFresh("meti", t);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(cancelPendingFresh("meti", t)).toBe(false);
  });

  it("comes when the delay sends the held request", async () => {
    const t = thread();
    defer(t);
    const sent = vi.fn();
    whenFreshSent("meti", t, sent);
    await vi.advanceTimersByTimeAsync(8001);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("does not come when the request is cancelled, and comes at once when nothing is held", async () => {
    const t = thread();
    defer(t);
    const sent = vi.fn();
    whenFreshSent("meti", t, sent);
    cancelPendingFresh("meti", t);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sent).not.toHaveBeenCalled();
    const late = vi.fn();
    whenFreshSent("meti", t, late);
    expect(late).toHaveBeenCalledTimes(1);
  });
});
