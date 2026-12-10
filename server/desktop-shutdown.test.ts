import { describe, expect, it, vi } from "vitest";

import { SHUTDOWN_MESSAGE } from "../electron/utility-stop.mjs";
import { isShutdownMessage, onShutdownMessage } from "./desktop-shutdown.ts";
import { createGracefulShutdown } from "./graceful-shutdown.ts";

function port() {
  let listener: ((event: { data?: unknown }) => void) | undefined;
  return { on: (_event: "message", fn: (event: { data?: unknown }) => void) => { listener = fn; }, send: (data: unknown) => listener?.({ data }) };
}

describe("the desktop shutdown message", () => {
  it("is recognised by its type only", () => {
    expect(isShutdownMessage(SHUTDOWN_MESSAGE)).toBe(true);
    expect(isShutdownMessage({ type: "seira:shutdown" })).toBe(true);
    for (const other of [null, undefined, "seira:shutdown", { type: "seira:other" }, {}, []]) expect(isShutdownMessage(other)).toBe(false);
  });

  it("runs the shutdown once for the message and ignores other messages", () => {
    const parent = port();
    const shutdown = vi.fn();
    onShutdownMessage(parent, shutdown);
    parent.send({ type: "seira:managed-library" });
    parent.send(undefined);
    expect(shutdown).not.toHaveBeenCalled();
    parent.send({ type: "seira:shutdown" });
    expect(shutdown).toHaveBeenCalledTimes(1);
  });

  it("does nothing without a parent port", () => {
    expect(() => onShutdownMessage(undefined, vi.fn())).not.toThrow();
  });

  it("closes once when a signal and the message both arrive", async () => {
    const parent = port();
    const exit = vi.fn();
    const cleanup = vi.fn();
    const graceful = createGracefulShutdown({ cleanup: [cleanup], exit });
    onShutdownMessage(parent, () => graceful());
    graceful();
    parent.send({ type: "seira:shutdown" });
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0, true));
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
  });
});
