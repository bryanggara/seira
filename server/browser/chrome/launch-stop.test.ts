import { describe, expect, it } from "vitest";

import { SHUTDOWN_DEADLINE_MS } from "../../graceful-shutdown.ts";
import { CLOSE_ESCALATION_MAX_MS, CLOSE_GRACE_MAX_MS, stopChrome, type StopSteps } from "./launch.ts";

function run(platform: NodeJS.Platform, graceMs: number, exitsAtWait: number | null = null) {
  const log: string[] = [];
  let waits = 0;
  const steps: StopSteps = {
    platform,
    wait: async (ms) => {
      log.push(`wait ${ms}`);
      return exitsAtWait !== null && waits++ >= exitsAtWait ? { code: 0, signal: null } : null;
    },
    closePipe: () => void log.push("pipe"),
    signal: (signal) => void log.push(signal),
  };
  return { log, result: stopChrome(steps, graceMs) };
}

const total = (log: string[]) => log.filter((line) => line.startsWith("wait ")).reduce((sum, line) => sum + Number(line.slice(5)), 0);

describe("stopping Chrome", () => {
  it("skips the signal that does nothing on Windows and goes to the forced kill", async () => {
    const { log, result } = run("win32", 5_000);
    expect(await result).toEqual({ code: null, signal: "SIGKILL" });
    expect(log).toEqual(["wait 4000", "pipe", "wait 1000", "SIGKILL", "wait 1000"]);
  });

  it("keeps the terminate step before the forced kill elsewhere", async () => {
    for (const platform of ["linux", "darwin"] as const) {
      const { log, result } = run(platform, 5_000);
      await result;
      expect(log).toEqual(["wait 4000", "pipe", "wait 1000", "SIGTERM", "wait 1000", "SIGKILL", "wait 1000"]);
    }
  });

  it("fits every platform inside the shutdown deadline, whatever the grace asked for", async () => {
    for (const platform of ["win32", "linux", "darwin"] as const) {
      for (const graceMs of [0, 3_000, 5_000, 60_000]) {
        const { log, result } = run(platform, graceMs);
        await result;
        expect(total(log)).toBeLessThanOrEqual(CLOSE_ESCALATION_MAX_MS);
      }
    }
    expect(CLOSE_ESCALATION_MAX_MS).toBeLessThanOrEqual(SHUTDOWN_DEADLINE_MS);
    expect(CLOSE_GRACE_MAX_MS).toBeLessThan(SHUTDOWN_DEADLINE_MS);
  });

  it("stops escalating once Chrome has exited", async () => {
    const polite = run("linux", 5_000, 0);
    expect(await polite.result).toEqual({ code: 0, signal: null });
    expect(polite.log).toEqual(["wait 4000"]);
    const unpiped = run("win32", 5_000, 1);
    await unpiped.result;
    expect(unpiped.log).toEqual(["wait 4000", "pipe", "wait 1000"]);
  });
});
