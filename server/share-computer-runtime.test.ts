import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createShareComputer, type ShareComputerDeps } from "./share-computer-runtime.ts";
import { openTunnelCredentials, type RunningTunnel, type TunnelAccount } from "./tunnel.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ENV = { SEIRA_CONTROL_PLANE_URL: "https://accounts.example.test" } as NodeJS.ProcessEnv;
const ADDRESS = "https://c-a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1.seira.run";

async function signedIn(dir: string, withAddress: boolean): Promise<void> {
  await openTunnelCredentials(dir).update((current) => {
    const next = { ...current, companionAccountEmail: "owner@example.test" };
    return withAddress
      ? { ...next, managedCompanionEndpointUrl: ADDRESS, managedCompanionConnectorToken: "t".repeat(64), managedCompanionOriginVersion: 2 }
      : next;
  });
}

function fakeAccount(dir: string, status: "ready" | "signed-out" = "ready"): TunnelAccount {
  const service = {
    retry: vi.fn(async () => ({ status })),
    restore: vi.fn(async () => ({ status })),
    requestCode: vi.fn(async () => ({ status: "code-sent" })),
    verifyCode: vi.fn(async () => ({ status })),
    dispose: vi.fn(),
  };
  return { service: service as never, credentials: openTunnelCredentials(dir), controlPlane: "https://accounts.example.test" };
}

function setup(over: { enabled?: boolean; portFree?: boolean; email?: boolean; address?: boolean; env?: NodeJS.ProcessEnv } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "share-computer-"));
  dirs.push(dir);
  const state = { enabled: over.enabled ?? false };
  const stop = vi.fn(async () => undefined);
  const startTunnel = vi.fn((options: { onState?: (s: unknown) => void }) => {
    const running: RunningTunnel = {
      address: ADDRESS,
      state: () => ({ status: "ready", ready: true }) as never,
      started: Promise.resolve({ status: "ready", ready: true } as never),
      restart: async () => ({ status: "ready", ready: true }) as never,
      stop,
    };
    options.onState?.({ status: "ready", ready: true });
    return running;
  });
  const account = vi.fn(() => fakeAccount(dir));
  const deps: ShareComputerDeps & { seams: NonNullable<ShareComputerDeps["seams"]> } = {
    dataDir: dir,
    env: over.env ?? ENV,
    enabled: () => state.enabled,
    setEnabled: vi.fn((on: boolean) => { state.enabled = on; }),
    openListener: vi.fn(async () => undefined),
    closeListener: vi.fn(async () => undefined),
    signOutMembers: vi.fn(),
    seams: { startTunnel: startTunnel as never, account, binary: () => "/bin/cloudflared", guardian: () => "/guardian.js", originPortFree: async () => over.portFree ?? true, startWaitMs: 50 },
  };
  const ready = (async () => {
    if (over.email !== false) await signedIn(dir, over.address !== false);
  })();
  return { dir, deps, state, startTunnel, account, stop, ready, share: createShareComputer(deps) };
}

describe("share this computer: runtime", () => {
  it("AC-14 starts nothing and builds no account service while sharing is off", async () => {
    const run = setup();
    await run.ready;
    expect(run.share.snapshot()).toMatchObject({ enabled: false, state: "off", address: null });
    await run.share.resume();
    expect(run.startTunnel).not.toHaveBeenCalled();
    expect(run.account).not.toHaveBeenCalled();
    expect(run.deps.openListener).not.toHaveBeenCalled();
  });

  it("AC-02 asks for the account first when the computer has none, and saves nothing", async () => {
    const run = setup({ email: false });
    await run.ready;
    expect((await run.share.start()).state).toBe("needs-account");
    expect(run.state.enabled).toBe(false);
    expect(run.startTunnel).not.toHaveBeenCalled();
  });

  it("AC-02 turns on: opens the listener, starts the tunnel and reports the address", async () => {
    const run = setup();
    await run.ready;
    const snapshot = await run.share.start();
    expect(snapshot).toMatchObject({ enabled: true, state: "on", address: ADDRESS });
    expect(run.share.address()).toBe(ADDRESS);
    expect(run.deps.openListener).toHaveBeenCalledTimes(1);
    expect(run.startTunnel).toHaveBeenCalledTimes(1);
    await run.share.start();
    expect(run.startTunnel).toHaveBeenCalledTimes(1);
  });

  it("AC-11 turns off: stops the address, closes the listener and signs members out", async () => {
    const run = setup();
    await run.ready;
    await run.share.start();
    const snapshot = await run.share.stop();
    expect(snapshot).toMatchObject({ enabled: false, state: "off", address: null });
    expect(run.share.address()).toBeNull();
    expect(run.stop).toHaveBeenCalled();
    expect(run.deps.closeListener).toHaveBeenCalled();
    expect(run.deps.signOutMembers).toHaveBeenCalledTimes(1);
  });

  it("brings the address back at boot when sharing was left on", async () => {
    const run = setup({ enabled: true });
    await run.ready;
    await run.share.resume();
    expect(run.share.address()).toBe(ADDRESS);
  });

  it("shutdown ends the address and keeps the saved choice", async () => {
    const run = setup();
    await run.ready;
    await run.share.start();
    await run.share.shutdown();
    expect(run.share.address()).toBeNull();
    expect(run.state.enabled).toBe(true);
    expect(run.deps.signOutMembers).not.toHaveBeenCalled();
  });

  it("reports the phone connection when its port is busy, and leaves sharing off", async () => {
    const run = setup({ portFree: false });
    await run.ready;
    expect(await run.share.start()).toMatchObject({ enabled: false, state: "error", problem: "phone" });
    expect(run.startTunnel).not.toHaveBeenCalled();
  });

  it("reports a missing connector program", async () => {
    const run = setup();
    await run.ready;
    run.deps.seams.binary = () => null;
    expect(await createShareComputer(run.deps).start()).toMatchObject({ state: "error", problem: "connector" });
  });

  it("reverts to off when no address can be made", async () => {
    const run = setup({ address: false });
    await run.ready;
    expect(await run.share.start()).toMatchObject({ enabled: false, state: "error", problem: "unavailable" });
    expect(run.state.enabled).toBe(false);
  });
});
