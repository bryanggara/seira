import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionRegistry } from "./sessions.ts";
import { guessableSetupCode, openSetupCode, SETUP_CODE_LIFETIME_MS, takeSetupCode } from "./setup-code.ts";

const CODE = "Q8WN3TRZ5KHF";
const OTHER_CODE = "M4PX9GVB7CJS";
const DAY = 24 * 3_600_000;
let dir: string;
let logs: string[];
const log = (line: string) => { logs.push(line); };
const registryAt = (now?: () => number) => new SessionRegistry({ file: join(dir, "sessions.json"), ...(now ? { now } : {}) });
const open = (registry: SessionRegistry, raw: string | undefined, host: "server" | "desktop" | "hosted" | "cloud" = "server", now?: () => number) =>
  openSetupCode({ raw, dataDir: dir, sessions: registry, host, log, ...(now ? { now } : {}) });
const record = () => JSON.parse(readFileSync(join(dir, "setup-code.json"), "utf8")) as { used: string[]; opened: Record<string, number> };
const signInWith = (registry: SessionRegistry, code: string) => registry.exchange({ code, label: "Browser", source: "10.0.0.9" });

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "seira-setup-code-")); logs = []; });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe("takeSetupCode", () => {
  it("returns the trimmed value and removes it from the environment", () => {
    const env: NodeJS.ProcessEnv = { SEIRA_SETUP_CODE: `  ${CODE} \n`, OTHER: "x" };
    expect(takeSetupCode(env)).toBe(CODE);
    expect("SEIRA_SETUP_CODE" in env).toBe(false);
    expect(env.OTHER).toBe("x");
  });

  it("returns nothing for an empty value and still removes it", () => {
    const env: NodeJS.ProcessEnv = { SEIRA_SETUP_CODE: "   " };
    expect(takeSetupCode(env)).toBeUndefined();
    expect("SEIRA_SETUP_CODE" in env).toBe(false);
    expect(takeSetupCode({})).toBeUndefined();
  });
});

describe("guessableSetupCode", () => {
  it.each([
    ["an example from the docs", "7KQ2M9XDH4TP"],
    ["the pairing example", "RR8YBLR6H939"],
    ["one symbol", "XXXXXXXXXXXX"],
    ["few distinct symbols", "222242228222"],
    ["a run of the alphabet", "ABCDEFGHJKLM"],
    ["a run that wraps", "WXYZ23456789"],
    ["a backward run", "MLKJHGFEDCBA"],
  ])("refuses %s", (_name, code) => { expect(guessableSetupCode(code)).toBe(true); });

  it("accepts random codes", () => {
    expect(guessableSetupCode(CODE)).toBe(false);
    expect(guessableSetupCode(OTHER_CODE)).toBe(false);
  });
});

describe("openSetupCode", () => {
  it("does nothing without a value", () => {
    const registry = registryAt();
    open(registry, undefined);
    expect(registry.openPairings()).toEqual([]);
    expect(logs).toEqual([]);
  });

  it("opens an admin and client pairing for the code, in any spelling", () => {
    const registry = registryAt();
    const before = Date.now();
    open(registry, "q8wn-3trz-5khf");
    const [pairing] = registry.openPairings();
    expect(pairing?.scopes).toEqual(["admin", "client"]);
    expect(pairing?.label).toBe("Setup");
    expect(pairing!.expiresAt - before).toBeGreaterThanOrEqual(SETUP_CODE_LIFETIME_MS - 1000);
    expect(logs).toHaveLength(1);
    expect(logs[0]).not.toContain(CODE);
    expect(signInWith(registry, CODE).ok).toBe(true);
  });

  it("records the code as used before the session is issued", () => {
    const registry = registryAt();
    let recordedAtIssue: string | null = null;
    registry.onSessionIssued(() => { recordedAtIssue = existsSync(join(dir, "setup-code.json")) ? readFileSync(join(dir, "setup-code.json"), "utf8") : null; });
    open(registry, CODE);
    signInWith(registry, CODE);
    const used = JSON.parse(recordedAtIssue!) as { used: string[] };
    expect(used.used).toHaveLength(1);
    expect(used.used[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(logs.at(-1)).toMatch(/no longer valid/);
    expect(logs.join("\n")).not.toContain(CODE);
  });

  it("does not open again after a restart", () => {
    const first = registryAt();
    open(first, CODE);
    signInWith(first, CODE);
    logs = [];
    const restarted = registryAt();
    open(restarted, CODE);
    expect(restarted.openPairings()).toEqual([]);
    expect(logs).toEqual([expect.stringMatching(/already used/)]);
  });

  it("opens a new value only while the server has no admin", () => {
    const first = registryAt();
    open(first, CODE);
    signInWith(first, CODE);
    logs = [];
    const restarted = registryAt();
    open(restarted, OTHER_CODE);
    expect(restarted.openPairings()).toEqual([]);
    expect(logs).toEqual([expect.stringMatching(/already has an admin/)]);
    expect(record().used).toHaveLength(2);
    for (const session of restarted.list()) restarted.revoke(session.id);
    logs = [];
    open(registryAt(), OTHER_CODE);
    expect(logs).toEqual([expect.stringMatching(/already used/)]);
    open(registryAt(), "R7DT2HQW6NXE");
    expect(logs.at(-1)).toMatch(/is open/);
  });

  it("ends when an admin signs in another way", () => {
    const registry = registryAt();
    open(registry, CODE);
    const client = registry.openPairing({ scopes: ["client"] });
    expect(signInWith(registry, client.code).ok).toBe(true);
    expect(registry.openPairings()).toHaveLength(1);
    const admin = registry.openPairing({ scopes: ["admin"] });
    expect(signInWith(registry, admin.code).ok).toBe(true);
    expect(registry.openPairings()).toEqual([]);
    expect(logs.at(-1)).toMatch(/another way/);
    expect(record().used).toHaveLength(1);
    expect(signInWith(registry, CODE).ok).toBe(false);
  });

  it("expires a fixed time after its first opening, across restarts", () => {
    const start = Date.now();
    open(registryAt(), CODE, "server", () => start);
    expect(Object.values(record().opened)).toEqual([start]);
    const later = registryAt();
    open(later, CODE, "server", () => start + 3 * DAY);
    const [pairing] = later.openPairings();
    expect(pairing!.expiresAt - Date.now()).toBeLessThanOrEqual(SETUP_CODE_LIFETIME_MS - 3 * DAY);
    expect(pairing!.expiresAt - Date.now()).toBeGreaterThan(SETUP_CODE_LIFETIME_MS - 3 * DAY - 1000);
    logs = [];
    const expired = registryAt();
    open(expired, CODE, "server", () => start + SETUP_CODE_LIFETIME_MS);
    expect(expired.openPairings()).toEqual([]);
    expect(logs).toEqual([expect.stringMatching(/expired/)]);
  });

  it("refuses a code that is easy to guess", () => {
    const registry = registryAt();
    open(registry, "7KQ2-M9XD-H4TP");
    expect(registry.openPairings()).toEqual([]);
    expect(logs).toEqual([expect.stringMatching(/too easy to guess/)]);
    expect(existsSync(join(dir, "setup-code.json"))).toBe(false);
  });

  it("rejects a value that is not a pairing code and prints neither the value nor a usable example", () => {
    const registry = registryAt();
    open(registry, "not-my-code-value");
    expect(registry.openPairings()).toEqual([]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("XXXX-XXXX-XXXX");
    expect(logs[0]).not.toContain("not-my-code-value");
    expect(logs[0]!.replaceAll("XXXX-XXXX-XXXX", "")).not.toMatch(/[2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4}/);
  });

  it.each(["desktop", "hosted", "cloud"] as const)("ignores the value on host %s", (host) => {
    const registry = registryAt();
    open(registry, CODE, host);
    expect(registry.openPairings()).toEqual([]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).not.toContain(CODE);
  });

  it("does not open when the record is unreadable", () => {
    writeFileSync(join(dir, "setup-code.json"), "{not json");
    const registry = registryAt();
    open(registry, CODE);
    expect(registry.openPairings()).toEqual([]);
    expect(logs).toEqual([expect.stringMatching(/cannot be read/)]);
  });

  it("reads a record without opening times", () => {
    writeFileSync(join(dir, "setup-code.json"), JSON.stringify({ used: [] }));
    const registry = registryAt();
    open(registry, CODE);
    expect(registry.openPairings()).toHaveLength(1);
  });

  it("writes the record with mode 0600", () => {
    const registry = registryAt();
    open(registry, CODE);
    signInWith(registry, CODE);
    if (process.platform !== "win32") expect(statSync(join(dir, "setup-code.json")).mode & 0o777).toBe(0o600);
  });
});
