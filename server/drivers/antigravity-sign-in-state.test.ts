import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { removeTempDir } from "../testing/cleanup.ts";
import {
  antigravityProfileAuthenticated,
  antigravityTokenPath,
  confirmAntigravitySignIn,
  dropAntigravitySignInMemory,
  forgetAntigravitySignIn,
  holdAntigravitySignIn,
  noteAntigravitySignInRequired,
  removeAntigravitySignIn,
  type AntigravityProfile,
} from "./antigravity-acp.ts";
import type { AntigravityRuntime } from "./antigravity-runtime.ts";
import { readSignInState, writeSignInState, type SignInState } from "./antigravity-sign-in-state.ts";

vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  return {
    ...real,
    openSync: vi.fn(real.openSync),
    writeSync: vi.fn(real.writeSync),
    fsyncSync: vi.fn(real.fsyncSync),
    renameSync: vi.fn(real.renameSync),
    rmSync: vi.fn(real.rmSync),
  };
});

const real = await vi.importActual<typeof import("node:fs")>("node:fs");
const runtime: AntigravityRuntime = { executablePath: "/fixture/agy", harnessPath: "/fixture/harness", source: "managed", version: "1.5.19" };
const scratch: string[] = [];

const state = (overrides: Partial<SignInState> = {}): SignInState => ({ refused: [], unaccepted: [], pending: null, confirmed: null, ...overrides });
const stateFileOf = (tokenPath: string) => join(dirname(dirname(tokenPath)), "seira-sign-in.json");
const stored = (tokenPath: string) => JSON.parse(readFileSync(stateFileOf(tokenPath), "utf8")) as SignInState;
const errno = (code: string) => Object.assign(new Error(code), { code });

function account(id: string) {
  const baseDir = mkdtempSync(join(tmpdir(), "seira-antigravity-state-"));
  scratch.push(baseDir);
  const tokenPath = antigravityTokenPath(id, baseDir);
  mkdirSync(dirname(tokenPath), { recursive: true });
  const profile = { tokenPath } as AntigravityProfile;
  return { baseDir, tokenPath, profile, id };
}

/** Makes one step of the save fail for the state file only. */
function failing(step: "write" | "file sync" | "rename" | "folder sync" | "remove", code = "EIO") {
  const isStateScratch = (path: unknown) => typeof path === "string" && path.includes("seira-sign-in.json");
  const openedState = new Set<number>();
  vi.mocked(fs.openSync).mockImplementation(((path: any, ...rest: any[]) => {
    const fd = (real.openSync as any)(path, ...rest);
    if (isStateScratch(path)) openedState.add(fd);
    else if (typeof path === "string" && existsSync(path) && real.statSync(path).isDirectory()) openedState.add(-fd);
    return fd;
  }) as typeof fs.openSync);
  if (step === "write") {
    vi.mocked(fs.writeSync).mockImplementation(((fd: number, ...rest: any[]) => {
      if (openedState.has(fd)) throw errno(code);
      return (real.writeSync as any)(fd, ...rest);
    }) as typeof fs.writeSync);
  }
  if (step === "file sync" || step === "folder sync") {
    vi.mocked(fs.fsyncSync).mockImplementation(((fd: number) => {
      if (step === "file sync" ? openedState.has(fd) : openedState.has(-fd)) throw errno(code);
      return real.fsyncSync(fd);
    }) as typeof fs.fsyncSync);
  }
  if (step === "rename") {
    vi.mocked(fs.renameSync).mockImplementation(((from: any, to: any) => {
      if (isStateScratch(to)) throw errno(code);
      return real.renameSync(from, to);
    }) as typeof fs.renameSync);
  }
  if (step === "remove") {
    vi.mocked(fs.rmSync).mockImplementation(((path: any, ...rest: any[]) => {
      if (isStateScratch(path)) throw errno(code);
      return (real.rmSync as any)(path, ...rest);
    }) as typeof fs.rmSync);
  }
}

beforeEach(() => dropAntigravitySignInMemory());

afterEach(async () => {
  vi.mocked(fs.openSync).mockReset().mockImplementation(real.openSync);
  vi.mocked(fs.writeSync).mockReset().mockImplementation(real.writeSync);
  vi.mocked(fs.fsyncSync).mockReset().mockImplementation(real.fsyncSync);
  vi.mocked(fs.renameSync).mockReset().mockImplementation(real.renameSync);
  vi.mocked(fs.rmSync).mockReset().mockImplementation(real.rmSync);
  while (scratch.length) await removeTempDir(scratch.pop()!);
});

describe("storing the sign-in state", () => {
  it("syncs the file, replaces the stored one and syncs the folder, in that order", () => {
    const { tokenPath } = account("order");
    const order: string[] = [];
    vi.mocked(fs.fsyncSync).mockImplementation(((fd: number) => { order.push("fsync"); return real.fsyncSync(fd); }) as typeof fs.fsyncSync);
    vi.mocked(fs.renameSync).mockImplementation(((from: any, to: any) => { order.push("rename"); return real.renameSync(from, to); }) as typeof fs.renameSync);
    expect(writeSignInState(tokenPath, state({ refused: ["a"] }))).toBe(true);
    expect(order).toEqual(process.platform === "win32" ? ["fsync", "rename"] : ["fsync", "rename", "fsync"]);
    expect(stored(tokenPath)).toEqual(state({ refused: ["a"] }));
    expect(readdirSync(dirname(stateFileOf(tokenPath))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it.each([
    { step: "write", code: "ENOSPC" },
    { step: "file sync", code: "EIO" },
    { step: "rename", code: "EIO" },
  ] as const)("keeps the earlier state on disk when the $step fails with $code", ({ step, code }) => {
    const { tokenPath } = account(`fail-${step}`);
    expect(writeSignInState(tokenPath, state({ refused: ["earlier"] }))).toBe(true);
    failing(step, code);
    expect(writeSignInState(tokenPath, state({ confirmed: { runtime: "new" } }))).toBe(false);
    expect(stored(tokenPath)).toEqual(state({ refused: ["earlier"] }));
    expect(readSignInState(tokenPath)).toEqual(state({ refused: ["earlier"] }));
    expect(readdirSync(dirname(stateFileOf(tokenPath))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("reports a failed folder sync, with the replaced file on disk", () => {
    const { tokenPath } = account("fail-folder");
    failing("folder sync");
    expect(writeSignInState(tokenPath, state({ refused: ["a"] }))).toBe(false);
    expect(readSignInState(tokenPath)).toEqual(state({ refused: ["a"] }));
  });

  it("reports a state that could not be removed, and keeps the file", () => {
    const { tokenPath } = account("fail-remove");
    expect(writeSignInState(tokenPath, state({ refused: ["a"] }))).toBe(true);
    failing("remove");
    expect(writeSignInState(tokenPath, state())).toBe(false);
    expect(stored(tokenPath)).toEqual(state({ refused: ["a"] }));
  });

  it("reads the earlier state after a commit that stopped before the rename", () => {
    const { tokenPath } = account("interrupted");
    expect(writeSignInState(tokenPath, state({ refused: ["earlier"] }))).toBe(true);
    writeFileSync(`${stateFileOf(tokenPath)}.4242.tmp`, JSON.stringify(state({ confirmed: { runtime: "never committed" } })));
    expect(readSignInState(tokenPath)).toEqual(state({ refused: ["earlier"] }));
  });

  it("reads no confirmation after a first commit that stopped before the rename", () => {
    const { tokenPath } = account("interrupted-first");
    writeFileSync(`${stateFileOf(tokenPath)}.4242.tmp`, JSON.stringify(state({ confirmed: { runtime: "never committed" } })));
    expect(readSignInState(tokenPath)?.confirmed).toBeNull();
  });
});

describe("an authentication transition that cannot be stored", () => {
  it("does not start a sign-in, and holds nothing", () => {
    const { tokenPath } = account("hold-fails");
    failing("rename");
    expect(() => holdAntigravitySignIn(tokenPath, {})).toThrowError(/cannot start/u);
    expect(existsSync(stateFileOf(tokenPath))).toBe(false);
    vi.mocked(fs.renameSync).mockImplementation(real.renameSync);
    expect(() => holdAntigravitySignIn(tokenPath, {})).not.toThrow();
    expect(stored(tokenPath).pending).toEqual({ before: null });
  });

  it.each([
    { written: "no token", step: "rename" },
    { written: "a token the sign-in wrote", step: "remove" },
  ] as const)("does not count a sign-in with $written, and a restart reads it signed out", async ({ written, step }) => {
    const { tokenPath, profile } = account(`confirm-fails-${step}`);
    const key = {};
    holdAntigravitySignIn(tokenPath, key);
    if (written !== "no token") writeFileSync(tokenPath, "{}");
    failing(step, "ENOSPC");
    expect(() => confirmAntigravitySignIn(tokenPath, {}, runtime, key)).toThrowError(/could not be saved/u);
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(false);
    expect(readSignInState(tokenPath)?.confirmed ?? null).toBeNull();

    dropAntigravitySignInMemory();
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(false);
    vi.mocked(fs.renameSync).mockImplementation(real.renameSync);
    vi.mocked(fs.rmSync).mockImplementation(real.rmSync);
    if (written !== "no token") expect(() => holdAntigravitySignIn(tokenPath, {})).toThrowError(/nobody accepted/u);
    else expect(() => holdAntigravitySignIn(tokenPath, {})).not.toThrow();
  });

  it("keeps a refused token refused in memory when the refusal cannot be stored", async () => {
    const { tokenPath, profile } = account("refusal-fails");
    writeFileSync(tokenPath, "{}");
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(true);
    failing("file sync");
    noteAntigravitySignInRequired(tokenPath, runtime);
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(false);
  });

  it("reports a sign-out whose state cannot be stored, and still reads signed out", async () => {
    const { baseDir, tokenPath, profile, id } = account("signout-fails");
    const key = {};
    holdAntigravitySignIn(tokenPath, key);
    confirmAntigravitySignIn(tokenPath, {}, runtime, key);
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(true);
    failing("remove");
    await expect(removeAntigravitySignIn(id, baseDir)).rejects.toThrowError(/Signing out could not be saved/u);
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(false);
    expect(forgetAntigravitySignIn(tokenPath)).toBe(false);
  });
});
