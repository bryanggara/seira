import { appendFileSync, chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import type { ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ensureDirs } from "../config.ts";
import type { ProviderInstance } from "../contracts.ts";
import { ProviderAuthSessions } from "../provider-auth-sessions.ts";
import { recordEvents } from "../testing/events.ts";
import { removeTempDir } from "../testing/cleanup.ts";
import * as procs from "../procs.ts";
import {
  ANTIGRAVITY_AUTH_PREFIX,
  antigravityBrowserHelperProblem,
  antigravityProfileAuthenticated,
  antigravitySessionSetup,
  antigravitySignInSeen,
  antigravityTokenPath,
  confirmAntigravitySignIn,
  dropAntigravitySignInMemory,
  finishAntigravityRun,
  forgetAntigravitySignIn,
  linuxCaBundle,
  noteAntigravitySignInRequired,
  prepareAntigravityProfile,
  probeAntigravityModels,
  verifyAntigravityBrowserHelper,
} from "./antigravity-acp.ts";
import * as acp from "./antigravity-acp.ts";
import { AntigravityAuthController } from "./antigravity-auth.ts";
import * as runtimes from "./antigravity-runtime.ts";
import { resolveAntigravityRuntime, type AntigravityRuntime } from "./antigravity-runtime.ts";
import { AntigravityDriver, antigravitySignInError } from "./antigravity.ts";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, openSync: vi.fn(fs.openSync), readSync: vi.fn(fs.readSync) };
});
const { openSync: realOpenSync, readSync: realReadSync } = await vi.importActual<typeof import("node:fs")>("node:fs");

const TESTING = join(dirname(fileURLToPath(import.meta.url)), "..", "testing");
const FAKE_ACP = join(TESTING, "fake-acp-cli.ts");
const FAKE_SIGNIN = join(TESTING, "fake-antigravity-signin.ts");
const LINK = "https://accounts.google.com/o/oauth2/v2/auth?response_type=code&state=fixture&redirect_uri=http%3A%2F%2F127.0.0.1%3A54321%2F";
const LOGIN_NOTE = "Antigravity needs a Google account — choose Sign in with Google in engine setup";
const STILL_STOPPING = "An earlier Google sign-in for this account is still stopping. Try again in a moment.";
const SET_ASIDE = "This Antigravity account still stores a token from a Google sign-in nobody accepted. Sign out of Antigravity, then sign in again.";
const scratch: string[] = [];
const instances: ProviderInstance[] = [];

function fakeRuntime(source?: string) {
  const directory = mkdtempSync(join(tmpdir(), "seira-antigravity-sign-in-"));
  scratch.push(directory);
  const executable = join(directory, "fake-antigravity.ts");
  const harness = join(directory, process.platform === "win32" ? "localharness_external.exe" : "localharness_external");
  if (source === undefined) copyFileSync(FAKE_ACP, executable);
  else writeFileSync(executable, source);
  copyFileSync(FAKE_ACP, harness);
  if (process.platform !== "win32") {
    chmodSync(executable, 0o755);
    chmodSync(harness, 0o755);
  }
  return { directory, executable };
}

/** Answers every request but `authenticate`, where it does `onAuthenticate` (JavaScript with `message` in scope). */
const runtimeSource = (onAuthenticate: string) => `#!/usr/bin/env node
import { createInterface } from 'node:readline';
const reply = (id, body) => console.log(JSON.stringify({ jsonrpc: '2.0', id, ...body }));
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') reply(message.id, { result: { protocolVersion: 1, authMethods: [{ id: 'oauth-personal' }], agentCapabilities: {} } });
  else if (message.method === 'authenticate') { ${onAuthenticate} }
  else reply(message.id, { result: {} });
});
`;
const ASKS_FOR_SIGN_IN = `console.error(${JSON.stringify(ANTIGRAVITY_AUTH_PREFIX + LINK)});`;

/** Asks for Google in its first process only and, once the test writes `release`, writes `token` when given, confirms,
 * and then writes `confirmed`; the lookups after it are signed in at once. */
function confirmsOnRelease(directory: string, token?: string) {
  const writesToken = token ? `writeFileSync(${JSON.stringify(token)}, JSON.stringify({ fixture: 'a new sign-in' }));` : "";
  const asked = JSON.stringify(join(directory, "asked"));
  const release = join(directory, "release");
  const confirmed = join(directory, "confirmed");
  const source = runtimeSource(`if (existsSync(${asked})) reply(message.id, { result: {} }); else { writeFileSync(${asked}, ""); ${ASKS_FOR_SIGN_IN} const wait = setInterval(() => { if (!existsSync(${JSON.stringify(release)})) return; clearInterval(wait); ${writesToken} reply(message.id, { result: {} }); writeFileSync(${JSON.stringify(confirmed)}, ""); }, 10); }`)
    .replace("import { createInterface }", "import { existsSync, writeFileSync } from 'node:fs';\nimport { createInterface }");
  return { source, release, confirmed };
}

/** The offline Google sign-in, waiting on its redirect in the first process only, and storing a token or not. */
function signsInOnce(directory: string, storesToken: boolean): string {
  const asked = JSON.stringify(join(directory, "asked"));
  const swap = (source: string, from: string | RegExp, to: string) => {
    const swapped = source.replace(from, to);
    if (swapped === source) throw new Error(`fake-antigravity-signin.ts no longer has ${String(from)}`);
    return swapped;
  };
  let source = swap(String(readFileSync(FAKE_SIGNIN)), 'import { mkdirSync, writeFileSync } from "node:fs";', 'import { existsSync, mkdirSync, writeFileSync } from "node:fs";');
  source = swap(source, "  pending = message.id;", `  if (existsSync(${asked})) return void reply(message.id, {});\n  writeFileSync(${asked}, "");\n  pending = message.id;`);
  return storesToken ? source : swap(source, /^ {2}writeFileSync\(join\(directory, "acp_token\.json"\).*\n/mu, "");
}

/** What the account stores when a sign-in starts: no token, or a token a runtime refused, which the sign-in writes again
 * or leaves as it is. */
const STORED = [
  { stored: "no token", token: undefined },
  { stored: "a refused token the sign-in writes again", token: "rewritten" },
  { stored: "a refused token the sign-in keeps", token: "kept" },
] as const;
type Stored = (typeof STORED)[number]["token"];

/** Stores a token a runtime refused, unless `stored` is undefined; the sign-in's runtime writes it again for "rewritten". */
function refusedToken(instanceId: string, stored: Stored): string | undefined {
  if (!stored) return undefined;
  const token = storeToken(instanceId);
  noteAntigravitySignInRequired(token, undefined);
  if (stored === "kept") writeFileSync(token, "{}", { mode: 0o600 });
  return stored === "rewritten" ? token : undefined;
}

/** A sign-in through a browser session that the runtime confirmed, which that browser has not read yet: without a token
 * here, or over a refused token as `stored` says. `wrap` stands between the browser's sign-in sessions and the provider. */
async function confirmedNotRead(instanceId: string, wrap: (instance: ProviderInstance) => ProviderInstance = (instance) => instance, stored?: Stored) {
  ensureDirs();
  const fake = fakeRuntime();
  const runtime = confirmsOnRelease(fake.directory, refusedToken(instanceId, stored));
  writeFileSync(fake.executable, runtime.source);
  const instance = await create(instanceId, fake.executable);
  const signedIn = vi.fn();
  const sessions = new ProviderAuthSessions({ signedIn });
  const started = await sessions.start(wrap(instance), "browser-1");
  expect(started).toMatchObject({ phase: "waiting" });
  expect(await instance.getAuthentication!(started.flowId!)).toMatchObject({ phase: "waiting" });
  writeFileSync(runtime.release, "");
  await vi.waitFor(async () => expect(await instance.getAuthentication!(started.flowId!)).toMatchObject({ phase: "succeeded" }), { timeout: 10_000 });
  expect(existsSync(antigravityTokenPath(instanceId))).toBe(stored !== undefined);
  expect((await instance.snapshot()).authenticated).toBe(false);
  return { instance, sessions, flowId: started.flowId!, signedIn };
}

/** Moves the clock past a sign-in's five minutes, from whenever it is called. */
function pastExpiry() {
  const now = Date.now();
  return vi.spyOn(Date, "now").mockReturnValue(now + 5 * 60_000 + 1_000);
}

/** A sign-in its browser session accepted, which stores a token: the one way a token counts once an account has state. */
function acceptSignIn(tokenPath: string, runtime: AntigravityRuntime, contents: unknown = { fixture: "a new sign-in" }): void {
  const key = {};
  acp.holdAntigravitySignIn(tokenPath, key);
  writeFileSync(tokenPath, JSON.stringify(contents));
  confirmAntigravitySignIn(tokenPath, {}, runtime, key);
}

function storeToken(instanceId: string): string {
  const token = antigravityTokenPath(instanceId);
  mkdirSync(dirname(token), { recursive: true });
  writeFileSync(token, "{}", { mode: 0o600 });
  return token;
}

async function create(instanceId: string, executable: string, environment: Record<string, string> = {}) {
  const instance = await AntigravityDriver.create({
    instanceId, displayName: "Antigravity", enabled: true,
    config: { cli: executable, fullAuto: false },
    environment: { FAKE_ACP_AUTH_METHOD: "oauth-personal", ...environment },
  });
  instances.push(instance);
  return instance;
}

beforeEach(() => dropAntigravitySignInMemory());
/** A graceful restart of the server: the run ends clean, then memory is gone. */
const restartServer = () => {
  finishAntigravityRun();
  dropAntigravitySignInMemory();
};

afterEach(async () => {
  vi.restoreAllMocks();
  vi.mocked(openSync).mockReset().mockImplementation(realOpenSync);
  vi.mocked(readSync).mockReset().mockImplementation(realReadSync);
  vi.useRealTimers();
  for (const instance of instances.splice(0)) await instance.dispose();
  while (scratch.length) await removeTempDir(scratch.pop()!);
});

describe("a sign-in the runtime asks for in the middle of a turn", () => {
  it("fails the turn at once with the sign-in message and reports the account signed out until it signs in again", async () => {
    ensureDirs();
    const fake = fakeRuntime();
    const revoked = join(fake.directory, "revoked");
    writeFileSync(fake.executable, runtimeSource(`if (existsSync(${JSON.stringify(revoked)})) { ${ASKS_FOR_SIGN_IN} } else reply(message.id, { result: {} });`)
      .replace("import { createInterface }", "import { existsSync } from 'node:fs';\nimport { createInterface }"));
    const instanceId = "antigravity-revoked";
    const token = storeToken(instanceId);
    const instance = await create(instanceId, fake.executable);
    await instance.refreshModels?.().catch(() => {});
    expect((await instance.snapshot()).authenticated).toBe(true);
    writeFileSync(revoked, "");
    const recorder = recordEvents(instance.adapter);
    const started = Date.now();
    const { turnId } = await instance.adapter.sendTurn({ threadId: "revoked", text: "hello", cwd: fake.directory });
    await recorder.until((event) => event.type === "turn.completed" && event.turnId === turnId);
    expect(Date.now() - started).toBeLessThan(30_000);
    const events = recorder.events.filter((event) => event.turnId === turnId);
    expect(events).toContainEqual(expect.objectContaining({ type: "runtime.error", message: LOGIN_NOTE, setup: true }));
    expect(events.at(-1)).toMatchObject({ type: "turn.completed", ok: false, stopReason: "auth_required" });
    expect((await instance.snapshot()).authenticated).toBe(false);

    const next = await instance.adapter.sendTurn({ threadId: "revoked", text: "again", cwd: fake.directory });
    await recorder.until((event) => event.type === "turn.completed" && event.turnId === next.turnId);
    expect(recorder.events.at(-1)).toMatchObject({ type: "turn.completed", ok: false, stopReason: "auth_required" });

    writeFileSync(token, JSON.stringify({ fixture: "written by a runtime, no sign-in accepted" }));
    utimesSync(token, new Date(), new Date(Date.now() + 5_000));
    expect((await instance.snapshot()).authenticated).toBe(false);
    acceptSignIn(token, await resolveAntigravityRuntime(fake.executable));
    expect((await instance.snapshot()).authenticated).toBe(true);
  }, 60_000);

  it("treats the protocol's sign-in-required error the same way", async () => {
    ensureDirs();
    const fake = fakeRuntime();
    const instanceId = "antigravity-auth-required";
    storeToken(instanceId);
    const instance = await create(instanceId, fake.executable, { FAKE_ACP_MODE: "auth-required" });
    const recorder = recordEvents(instance.adapter);
    const { turnId } = await instance.adapter.sendTurn({ threadId: "auth-required", text: "hello", cwd: fake.directory });
    await recorder.until((event) => event.type === "turn.completed" && event.turnId === turnId);
    const events = recorder.events.filter((event) => event.turnId === turnId);
    expect(events).toContainEqual(expect.objectContaining({ type: "runtime.error", message: LOGIN_NOTE, setup: true }));
    expect(events.at(-1)).toMatchObject({ type: "turn.completed", ok: false, stopReason: "auth_required" });
    expect((await instance.snapshot()).authenticated).toBe(false);
  }, 60_000);

  it("reads signed in again after a sign-in that succeeds without rewriting the stored token", async () => {
    ensureDirs();
    const fake = fakeRuntime();
    const mode = join(fake.directory, "mode");
    writeFileSync(mode, "auth-required");
    writeFileSync(fake.executable, `#!/usr/bin/env node\nimport { readFileSync } from 'node:fs';\nprocess.env.FAKE_ACP_MODE = readFileSync(${JSON.stringify(mode)}, 'utf8');\nawait import(${JSON.stringify(pathToFileURL(FAKE_ACP).href)});\n`);
    const instanceId = "antigravity-signed-in-again";
    const token = storeToken(instanceId);
    const instance = await create(instanceId, fake.executable);
    const recorder = recordEvents(instance.adapter);
    const { turnId } = await instance.adapter.sendTurn({ threadId: "again", text: "hello", cwd: fake.directory });
    await recorder.until((event) => event.type === "turn.completed" && event.turnId === turnId);
    expect(existsSync(token)).toBe(false);
    expect((await instance.snapshot()).authenticated).toBe(false);
    writeFileSync(mode, "happy");
    const signedIn = vi.fn();
    expect(await new ProviderAuthSessions({ signedIn }).start(instance, "browser-1")).toMatchObject({ phase: "succeeded" });
    expect(signedIn).toHaveBeenCalledExactlyOnceWith(instanceId);
    expect((await instance.snapshot()).authenticated).toBe(true);
  }, 60_000);

  it("reads signed in after a sign-in the runtime confirms without a token here, until it asks again or the account signs out", async () => {
    ensureDirs();
    const fake = fakeRuntime();
    const mode = join(fake.directory, "mode");
    writeFileSync(mode, "happy");
    writeFileSync(fake.executable, `#!/usr/bin/env node\nimport { readFileSync } from 'node:fs';\nprocess.env.FAKE_ACP_MODE = readFileSync(${JSON.stringify(mode)}, 'utf8');\nawait import(${JSON.stringify(pathToFileURL(FAKE_ACP).href)});\n`);
    const instanceId = "antigravity-own-login";
    const token = antigravityTokenPath(instanceId);
    const instance = await create(instanceId, fake.executable);
    const sessions = new ProviderAuthSessions();
    expect((await instance.snapshot()).authenticated).toBe(false);

    expect(await sessions.start(instance, "browser-1")).toMatchObject({ phase: "succeeded" });
    expect(existsSync(token)).toBe(false);
    expect((await instance.snapshot()).authenticated).toBe(true);

    writeFileSync(mode, "auth-required");
    const recorder = recordEvents(instance.adapter);
    const { turnId } = await instance.adapter.sendTurn({ threadId: "own-login", text: "hello", cwd: fake.directory });
    await recorder.until((event) => event.type === "turn.completed" && event.turnId === turnId);
    expect(recorder.events.at(-1)).toMatchObject({ type: "turn.completed", ok: false, stopReason: "auth_required" });
    expect((await instance.snapshot()).authenticated).toBe(false);

    writeFileSync(mode, "happy");
    expect(await sessions.start(instance, "browser-1")).toMatchObject({ phase: "succeeded" });
    expect((await instance.snapshot()).authenticated).toBe(true);
    await instance.signOut!();
    expect((await instance.snapshot()).authenticated).toBe(false);
  }, 60_000);

  it.each(STORED)("counts a sign-in over $stored only once the browser that started it reads the result", async ({ token }) => {
    const { instance, sessions, flowId, signedIn } = await confirmedNotRead(`antigravity-accepted-${token ?? "none"}`, undefined, token);
    await expect(sessions.status(instance.instanceId, "browser-2", flowId)).rejects.toMatchObject({ status: 404 });
    expect((await instance.snapshot()).authenticated).toBe(false);
    expect(await sessions.status(instance.instanceId, "browser-1", flowId)).toMatchObject({ phase: "succeeded" });
    expect((await instance.snapshot()).authenticated).toBe(true);
    // Reading it again is still a success, announced once.
    expect(await sessions.status(instance.instanceId, "browser-1", flowId)).toMatchObject({ phase: "succeeded" });
    expect(signedIn).toHaveBeenCalledExactlyOnceWith(instance.instanceId);
  }, 60_000);

  it.each(STORED)("does not count a sign-in over $stored whose success the browser read just before it expired but took just after", async ({ token }) => {
    let clock: ReturnType<typeof pastExpiry> | undefined;
    const { instance, sessions, flowId, signedIn } = await confirmedNotRead(`antigravity-taken-late-${token ?? "none"}`, (instance) => ({
      ...instance,
      getAuthentication: async (id: string) => {
        const status = await instance.getAuthentication!(id);
        if (status.phase === "succeeded") clock ??= pastExpiry();
        return status;
      },
    }), token);
    expect(await sessions.status(instance.instanceId, "browser-1", flowId)).toMatchObject({ phase: "expired" });
    expect(clock).toBeDefined();
    clock!.mockRestore();
    expect(signedIn).not.toHaveBeenCalled();
    expect((await instance.snapshot()).authenticated).toBe(false);
    expect(await sessions.status(instance.instanceId, "browser-1", flowId)).toMatchObject({ phase: "expired" });
    expect(signedIn).not.toHaveBeenCalled();
  }, 60_000);

  it.each(STORED)("does not count a sign-in over $stored its browser cancelled after the runtime confirmed it but before reading the result, until a new one is taken, and starts none over a token it wrote", async ({ token }) => {
    const { instance, sessions, flowId } = await confirmedNotRead(`antigravity-cancelled-after-${token ?? "none"}`, undefined, token);
    await sessions.cancel(instance.instanceId, "browser-1", flowId);
    expect(await sessions.status(instance.instanceId, "browser-1", flowId)).toMatchObject({ phase: "cancelled" });
    expect((await instance.snapshot()).authenticated).toBe(false);
    const tokenPath = antigravityTokenPath(instance.instanceId);
    if (token === "rewritten") {
      const written = readFileSync(tokenPath, "utf8");
      const spawned = vi.spyOn(procs, "spawnCli");
      await expect(sessions.start(instance, "browser-1")).rejects.toMatchObject({ status: 409, message: SET_ASIDE });
      expect(spawned).not.toHaveBeenCalled();
      expect(readFileSync(tokenPath, "utf8")).toBe(written);
      expect((await instance.snapshot()).authenticated).toBe(false);
      spawned.mockRestore();
      await sessions.signOut(instance, "browser-1");
    }
    expect(await sessions.start(instance, "browser-1")).toMatchObject({ phase: "succeeded" });
    expect(existsSync(tokenPath)).toBe(token === "kept");
    expect((await instance.snapshot()).authenticated).toBe(true);
  }, 60_000);

  it.each(STORED)("does not count a sign-in over $stored whose browser reads the result only after it expired", async ({ token }) => {
    const { instance, sessions, flowId } = await confirmedNotRead(`antigravity-read-late-${token ?? "none"}`, undefined, token);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5 * 60_000 + 1_000);
    const status = await sessions.status(instance.instanceId, "browser-1", flowId);
    vi.restoreAllMocks();
    expect(status).toMatchObject({ phase: "expired" });
    expect((await instance.snapshot()).authenticated).toBe(false);
  }, 60_000);

  it("counts a sign-in without a token once the browser that started it pastes the redirect, and not another's", async () => {
    ensureDirs();
    const fake = fakeRuntime();
    writeFileSync(fake.executable, signsInOnce(fake.directory, false));
    const instance = await create("antigravity-pasted", fake.executable);
    const sessions = new ProviderAuthSessions();
    const started = await sessions.start(instance, "browser-1");
    const redirect = new URL(started.authorizationUrl!).searchParams.get("redirect_uri")!;
    await expect(sessions.complete(instance.instanceId, "browser-2", started.flowId!, `${redirect}?state=fixture&code=other`)).rejects.toMatchObject({ status: 404 });
    expect((await instance.snapshot()).authenticated).toBe(false);
    await sessions.complete(instance.instanceId, "browser-1", started.flowId!, `${redirect}?state=fixture&code=pasted`);
    expect(existsSync(antigravityTokenPath(instance.instanceId))).toBe(false);
    expect((await instance.snapshot()).authenticated).toBe(true);
  }, 60_000);

  it.each([false, true])("does not count a pasted redirect when the runtime finishes with it only after the sign-in expired (stores a token: %s)", async (storesToken) => {
    ensureDirs();
    const fake = fakeRuntime();
    writeFileSync(fake.executable, signsInOnce(fake.directory, storesToken));
    const instance = await create(`antigravity-pasted-late-${storesToken}`, fake.executable);
    const signedIn = vi.fn();
    const sessions = new ProviderAuthSessions({ signedIn });
    let clock: ReturnType<typeof pastExpiry> | undefined;
    const started = await sessions.start({
      ...instance,
      completeAuthentication: async (flowId: string, callbackUrl: string) => {
        await instance.completeAuthentication!(flowId, callbackUrl);
        clock = pastExpiry();
      },
    }, "browser-1");
    const redirect = new URL(started.authorizationUrl!).searchParams.get("redirect_uri")!;
    await expect(sessions.complete(instance.instanceId, "browser-1", started.flowId!, `${redirect}?state=fixture&code=pasted`))
      .rejects.toMatchObject({ status: 409 });
    expect(clock).toBeDefined();
    clock!.mockRestore();
    expect(signedIn).not.toHaveBeenCalled();
    expect(existsSync(antigravityTokenPath(instance.instanceId))).toBe(storesToken);
    expect((await instance.snapshot()).authenticated).toBe(false);
    await expect(sessions.status(instance.instanceId, "browser-1", started.flowId!)).rejects.toMatchObject({ status: 404 });
  }, 60_000);

  it("reads a sign-in that stored a token from that token alone: without it the account reads signed out", async () => {
    ensureDirs();
    const fake = fakeRuntime();
    writeFileSync(fake.executable, signsInOnce(fake.directory, true));
    const instance = await create("antigravity-token-sign-in", fake.executable);
    const sessions = new ProviderAuthSessions();
    const started = await sessions.start(instance, "browser-1");
    const redirect = new URL(started.authorizationUrl!).searchParams.get("redirect_uri")!;
    await sessions.complete(instance.instanceId, "browser-1", started.flowId!, `${redirect}?state=fixture&code=pasted`);
    const token = antigravityTokenPath(instance.instanceId);
    expect(existsSync(token)).toBe(true);
    expect((await instance.snapshot()).authenticated).toBe(true);
    rmSync(token);
    expect((await instance.snapshot()).authenticated).toBe(false);
  }, 60_000);

  it("drops an earlier sign-in confirmed without a token once a later one stores a token, so removing it reads signed out", async () => {
    ensureDirs();
    const fake = fakeRuntime();
    writeFileSync(fake.executable, signsInOnce(fake.directory, false));
    const instance = await create("antigravity-token-after-confirmed", fake.executable);
    const token = antigravityTokenPath(instance.instanceId);
    const sessions = new ProviderAuthSessions();
    const first = await sessions.start(instance, "browser-1");
    const firstRedirect = new URL(first.authorizationUrl!).searchParams.get("redirect_uri")!;
    await sessions.complete(instance.instanceId, "browser-1", first.flowId!, `${firstRedirect}?state=fixture&code=pasted`);
    expect(existsSync(token)).toBe(false);
    expect((await instance.snapshot()).authenticated).toBe(true);
    // The accepted sign-in reads the models in the background, and that read calls `authenticate` too: let it end
    // before the fake asks again, or it takes the one request that asks for Google instead of the next sign-in.
    await instance.refreshModels!();

    rmSync(join(fake.directory, "asked"), { force: true });
    writeFileSync(fake.executable, signsInOnce(fake.directory, true));
    const second = await sessions.start(instance, "browser-1");
    expect(second).toMatchObject({ phase: "waiting", authorizationUrl: expect.any(String) });
    const secondRedirect = new URL(second.authorizationUrl!).searchParams.get("redirect_uri")!;
    await sessions.complete(instance.instanceId, "browser-1", second.flowId!, `${secondRedirect}?state=fixture&code=pasted`);
    expect(existsSync(token)).toBe(true);
    expect((await instance.snapshot()).authenticated).toBe(true);
    rmSync(token);
    expect((await instance.snapshot()).authenticated).toBe(false);
  }, 60_000);

  it("does not carry a sign-in confirmed without a token over to a provider that replaces it under the same id", async () => {
    ensureDirs();
    const { executable } = fakeRuntime(runtimeSource("reply(message.id, { result: {} });"));
    const first = await create("antigravity-replaced", executable);
    const sessions = new ProviderAuthSessions();
    expect(await sessions.start(first, "browser-1")).toMatchObject({ phase: "succeeded" });
    expect((await first.snapshot()).authenticated).toBe(true);

    const second = await create("antigravity-replaced", executable);
    expect((await second.snapshot()).authenticated).toBe(false);
    expect(await sessions.start(second, "browser-1")).toMatchObject({ phase: "succeeded" });
    // The replaced instance goes away after its successor signed in: that sign-in stays.
    instances.splice(instances.indexOf(first), 1);
    await first.dispose();
    expect((await second.snapshot()).authenticated).toBe(true);
  }, 60_000);

  it("keeps a successor's token refused when the provider it replaced goes away during the lookup that refused it", async () => {
    const fake = fakeRuntime();
    const runtime = await resolveAntigravityRuntime(fake.executable);
    const profile = await prepareAntigravityProfile({ instanceId: "successor-token", runtime, baseDir: fake.directory });
    const predecessor = {};
    confirmAntigravitySignIn(profile.tokenPath, predecessor, runtime);
    forgetAntigravitySignIn(profile.tokenPath);
    writeFileSync(profile.tokenPath, "{}");
    confirmAntigravitySignIn(profile.tokenPath, {}, runtime);
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(true);

    const seen = antigravitySignInSeen(profile.tokenPath);
    forgetAntigravitySignIn(profile.tokenPath, predecessor);
    noteAntigravitySignInRequired(profile.tokenPath, runtime, seen);
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(false);
  }, 60_000);

  /** A token a runtime refused, stored for a profile of its own. */
  async function refusedProfile(instanceId: string) {
    const fake = fakeRuntime();
    const runtime = await resolveAntigravityRuntime(fake.executable);
    const profile = await prepareAntigravityProfile({ instanceId, runtime, baseDir: fake.directory });
    writeFileSync(profile.tokenPath, "{}");
    noteAntigravitySignInRequired(profile.tokenPath, runtime);
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(false);
    return { fake, runtime, profile };
  }

  it("keeps a refused token refused when it comes back, and counts no other token that stood in its place until a sign-in is accepted", async () => {
    const fake = fakeRuntime();
    const runtime = await resolveAntigravityRuntime(fake.executable);
    const profile = await prepareAntigravityProfile({ instanceId: "refused-put-back", runtime, baseDir: fake.directory });
    writeFileSync(profile.tokenPath, "{}");
    const aside = `${profile.tokenPath}.aside`;
    linkSync(profile.tokenPath, aside);
    noteAntigravitySignInRequired(profile.tokenPath, runtime);
    expect(existsSync(profile.tokenPath)).toBe(false);
    writeFileSync(profile.tokenPath, JSON.stringify({ fixture: "another token" }));
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(false);
    rmSync(profile.tokenPath);
    linkSync(aside, profile.tokenPath);
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(false);
  });

  describe("after a restart of the server", () => {
    it("keeps a token stored before any sign-in state existed, and a token a sign-in took", async () => {
      const fake = fakeRuntime();
      const runtime = await resolveAntigravityRuntime(fake.executable);
      const profile = await prepareAntigravityProfile({ instanceId: "restart-stored", runtime, baseDir: fake.directory });
      writeFileSync(profile.tokenPath, "{}");
      restartServer();
      expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(true);

      const key = {};
      acp.holdAntigravitySignIn(profile.tokenPath, key);
      writeFileSync(profile.tokenPath, JSON.stringify({ fixture: "a new sign-in" }));
      confirmAntigravitySignIn(profile.tokenPath, {}, runtime, key);
      restartServer();
      expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(true);
    });

    it("keeps a refused token refused", async () => {
      const { runtime, profile } = await refusedProfile("restart-refused");
      restartServer();
      expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(false);
    });

    it("keeps unavailable a token that an interrupted sign-in wrote and no browser took", async () => {
      const fake = fakeRuntime();
      const runtime = await resolveAntigravityRuntime(fake.executable);
      const profile = await prepareAntigravityProfile({ instanceId: "restart-interrupted", runtime, baseDir: fake.directory });
      writeFileSync(profile.tokenPath, "{}");
      restartServer();
      acp.holdAntigravitySignIn(profile.tokenPath, {});
      writeFileSync(profile.tokenPath, JSON.stringify({ fixture: "written by the interrupted sign-in" }));
      restartServer();
      expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(false);
      expect(() => acp.holdAntigravitySignIn(profile.tokenPath, {})).toThrowError(SET_ASIDE);
      await acp.removeAntigravitySignIn("restart-interrupted", fake.directory);
      writeFileSync(profile.tokenPath, JSON.stringify({ fixture: "a later sign-in" }));
      const key = {};
      acp.holdAntigravitySignIn(profile.tokenPath, key);
      confirmAntigravitySignIn(profile.tokenPath, {}, runtime, key);
      expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(true);
    });

    it("sets the stored token aside when the stored state cannot be read", async () => {
      const fake = fakeRuntime();
      const runtime = await resolveAntigravityRuntime(fake.executable);
      const profile = await prepareAntigravityProfile({ instanceId: "restart-unreadable", runtime, baseDir: fake.directory });
      writeFileSync(profile.tokenPath, "{}");
      writeFileSync(join(dirname(dirname(profile.tokenPath)), "seira-sign-in.json"), "not json");
      restartServer();
      expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(false);
    });

    it("keeps a sign-in confirmed without a token, on its runtime only, until the account signs out", async () => {
      ensureDirs();
      const { executable } = fakeRuntime(runtimeSource("reply(message.id, { result: {} });"));
      const instanceId = "antigravity-restart-confirmed";
      const first = await create(instanceId, executable);
      expect(await new ProviderAuthSessions().start(first, "browser-1")).toMatchObject({ phase: "succeeded" });
      expect((await first.snapshot()).authenticated).toBe(true);

      restartServer();
      const second = await create(instanceId, executable);
      expect((await second.snapshot()).authenticated).toBe(true);
      await second.dispose();
      instances.splice(instances.indexOf(second), 1);
      const third = await create(instanceId, executable);
      expect((await third.snapshot()).authenticated).toBe(true);

      await third.signOut!();
      restartServer();
      const fourth = await create(instanceId, executable);
      expect((await fourth.snapshot()).authenticated).toBe(false);
    }, 60_000);

    it("keeps a sign-in the browser never took unavailable", async () => {
      const { instance } = await confirmedNotRead("antigravity-restart-untaken", undefined, "rewritten");
      restartServer();
      const restarted = await create(instance.instanceId, fakeRuntime().executable);
      expect((await restarted.snapshot()).authenticated).toBe(false);
      await expect(new ProviderAuthSessions().start(restarted, "browser-1")).rejects.toMatchObject({ status: 409, message: SET_ASIDE });
    }, 60_000);
  });

  // Windows does not replace a file that is open.
  it.skipIf(process.platform === "win32")("decides on the token it opened when another replaces it during the check", async () => {
    const { fake, runtime, profile } = await refusedProfile("refused-replaced");
    const replacement = join(fake.directory, "replacement.json");
    writeFileSync(replacement, JSON.stringify({ fixture: "another token" }));
    vi.mocked(openSync).mockImplementationOnce((path, ...rest) => {
      const fd = realOpenSync(path, ...rest);
      if (path === profile.tokenPath) renameSync(replacement, profile.tokenPath);
      return fd;
    });
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(false);
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(false);
  });

  it("does not read a token that changes while it is read", async () => {
    const fake = fakeRuntime();
    const runtime = await resolveAntigravityRuntime(fake.executable);
    const profile = await prepareAntigravityProfile({ instanceId: "token-written-during-check", runtime, baseDir: fake.directory });
    writeFileSync(profile.tokenPath, "{}");
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(true);
    const growsAsRead = (...args: Parameters<typeof realReadSync>) => {
      appendFileSync(profile.tokenPath, " ");
      return realReadSync(...args);
    };
    vi.mocked(readSync).mockImplementationOnce(growsAsRead as typeof readSync);
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(false);
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(false);
  });

  it("keeps a stored sign-in confirmed without a token for the next provider when the provider that confirmed it goes away", async () => {
    const fake = fakeRuntime();
    const runtime = await resolveAntigravityRuntime(fake.executable);
    const profile = await prepareAntigravityProfile({ instanceId: "released-sign-in", runtime, baseDir: fake.directory });
    const owner = {};
    confirmAntigravitySignIn(profile.tokenPath, owner, runtime);
    forgetAntigravitySignIn(profile.tokenPath, owner);
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(true);
    acp.adoptAntigravitySignIn(profile.tokenPath, {});
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(true);
  }, 60_000);

  it.each([
    { by: "a sign-out", owned: false },
  ])("ends a sign-in confirmed without a token when $by forgets it, and moves the account on", async ({ owned }) => {
    const fake = fakeRuntime();
    const runtime = await resolveAntigravityRuntime(fake.executable);
    const profile = await prepareAntigravityProfile({ instanceId: "forgotten-sign-in", runtime, baseDir: fake.directory });
    const owner = {};
    confirmAntigravitySignIn(profile.tokenPath, owner, runtime);
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(true);
    const seen = antigravitySignInSeen(profile.tokenPath);
    forgetAntigravitySignIn(profile.tokenPath, owned ? owner : undefined);
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(false);
    expect(antigravitySignInSeen(profile.tokenPath).generation).toBe(seen.generation + 1);
  }, 60_000);

  it("holds a sign-in confirmed without a token only on the runtime that signed in", async () => {
    ensureDirs();
    const signsIn = runtimeSource("reply(message.id, { result: {} });");
    const a = fakeRuntime(signsIn);
    const b = fakeRuntime(signsIn);
    const runtimeA = await resolveAntigravityRuntime(a.executable);
    const runtimeB = await resolveAntigravityRuntime(b.executable);
    const instance = await create("antigravity-two-runtimes", a.executable);
    const sessions = new ProviderAuthSessions();
    expect(await sessions.start(instance, "browser-1")).toMatchObject({ phase: "succeeded" });
    expect((await instance.snapshot()).authenticated).toBe(true);
    await instance.refreshModels!().catch(() => {});

    // The resolver now picks another runtime for the same instance and profile, which would say it is signed in.
    const resolver = vi.spyOn(runtimes, "resolveAntigravityRuntime").mockResolvedValue(runtimeB);
    const spawned = vi.spyOn(procs, "spawnCli");
    const startedB = () => spawned.mock.calls.filter((call) => call[0] === runtimeB.executablePath);
    expect((await instance.snapshot()).authenticated).toBe(false);
    await instance.refreshModels!().catch(() => {});
    const recorder = recordEvents(instance.adapter);
    const turn = await instance.adapter.sendTurn({ threadId: "two-runtimes", text: "hello", cwd: b.directory });
    await recorder.until((event) => event.type === "turn.completed" && event.turnId === turn.turnId);
    expect(recorder.events.at(-1)).toMatchObject({ type: "turn.completed", ok: false, stopReason: "auth_required" });
    expect(startedB()).toEqual([]);

    // The turn's sign-in check finds the first runtime and its launch the other: the launch checks again.
    let resolved = 0;
    resolver.mockImplementation(async () => (resolved++ === 0 ? runtimeA : runtimeB));
    const raced = await instance.adapter.sendTurn({ threadId: "two-runtimes-raced", text: "hello", cwd: b.directory });
    await recorder.until((event) => event.type === "turn.completed" && event.turnId === raced.turnId);
    expect(recorder.events.filter((event) => event.turnId === raced.turnId)).toContainEqual(expect.objectContaining({ type: "runtime.error", message: LOGIN_NOTE }));
    expect(recorder.events.at(-1)).toMatchObject({ type: "turn.completed", ok: false });
    expect(startedB()).toEqual([]);

    // The runtime that signed in still counts, a token counts on any runtime, and the other counts once it signs in.
    resolver.mockResolvedValue(runtimeA);
    expect((await instance.snapshot()).authenticated).toBe(true);
    resolver.mockResolvedValue(runtimeB);
    const token = antigravityTokenPath(instance.instanceId);
    acceptSignIn(token, runtimeB);
    expect((await instance.snapshot()).authenticated).toBe(true);
    rmSync(token);
    expect((await instance.snapshot()).authenticated).toBe(false);
    expect(await sessions.start(instance, "browser-1")).toMatchObject({ phase: "succeeded" });
    expect((await instance.snapshot()).authenticated).toBe(true);
  }, 90_000);

  it.each([
    { refusing: "another runtime", byA: false },
    { refusing: "the runtime that signed in", byA: true },
  ])("a turn on $refusing that asks for a sign-in ends a sign-in confirmed without a token either way", async ({ byA }) => {
    ensureDirs();
    const refuses = runtimeSource("reply(message.id, { error: { code: -32000, message: 'Authentication required' } });");
    const a = fakeRuntime(refuses);
    const b = fakeRuntime(refuses);
    const runtimeA = await resolveAntigravityRuntime(a.executable);
    const runtimeB = await resolveAntigravityRuntime(b.executable);
    const instance = await create(`antigravity-refused-by-${byA ? "a" : "b"}`, a.executable);
    confirmAntigravitySignIn(antigravityTokenPath(instance.instanceId), {}, runtimeA);
    // A token a sign-in stored since lets the other runtime start too.
    acceptSignIn(antigravityTokenPath(instance.instanceId), runtimeA);
    const refusing = byA ? runtimeA : runtimeB;
    const resolver = vi.spyOn(runtimes, "resolveAntigravityRuntime").mockResolvedValue(refusing);
    const spawned = vi.spyOn(procs, "spawnCli");
    const recorder = recordEvents(instance.adapter);
    const turn = await instance.adapter.sendTurn({ threadId: "refused", text: "hello", cwd: a.directory });
    await recorder.until((event) => event.type === "turn.completed" && event.turnId === turn.turnId);
    expect(recorder.events.at(-1)).toMatchObject({ type: "turn.completed", ok: false });
    expect(spawned.mock.calls.some((call) => call[0] === refusing.executablePath)).toBe(true);

    resolver.mockResolvedValue(runtimeA);
    expect((await instance.snapshot()).authenticated).toBe(false);
    // The refused token counts on no runtime.
    resolver.mockResolvedValue(runtimeB);
    expect((await instance.snapshot()).authenticated).toBe(false);
  }, 60_000);

  /** A runtime that holds `authenticate` until the test lets it go, then does `then`. */
  function heldAtAuthenticate(then: string) {
    const fake = fakeRuntime();
    const reached = join(fake.directory, "reached");
    const release = join(fake.directory, "release");
    writeFileSync(fake.executable, runtimeSource(`writeFileSync(${JSON.stringify(reached)}, ''); const wait = setInterval(() => { if (!existsSync(${JSON.stringify(release)})) return; clearInterval(wait); ${then} }, 10);`)
      .replace("import { createInterface }", "import { existsSync, writeFileSync } from 'node:fs';\nimport { createInterface }"));
    return { ...fake, reached, release };
  }

  it.each([
    { asks: "with the protocol's error", refuses: "reply(message.id, { error: { code: -32000, message: 'Authentication required' } });" },
    { asks: "with a link on stderr", refuses: ASKS_FOR_SIGN_IN },
  ])("a turn on the runtime that signed in that asks $asks while a turn on another runtime runs leaves no sign-in counted", async ({ refuses }) => {
    ensureDirs();
    const a = heldAtAuthenticate(refuses);
    const b = heldAtAuthenticate("reply(message.id, { result: {} });");
    const runtimeA = await resolveAntigravityRuntime(a.executable);
    const runtimeB = await resolveAntigravityRuntime(b.executable);
    const instance = await create("antigravity-overlapping-turns", a.executable);
    confirmAntigravitySignIn(antigravityTokenPath(instance.instanceId), {}, runtimeA);
    // A token a sign-in stored since lets the other runtime start too.
    acceptSignIn(antigravityTokenPath(instance.instanceId), runtimeA);
    const resolver = vi.spyOn(runtimes, "resolveAntigravityRuntime").mockResolvedValue(runtimeA);
    const recorder = recordEvents(instance.adapter);
    const turnA = await instance.adapter.sendTurn({ threadId: "overlap-a", text: "hello", cwd: a.directory });
    await vi.waitFor(() => expect(existsSync(a.reached)).toBe(true), { timeout: 10_000 });

    // The other runtime is resolved and running when the first one asks.
    resolver.mockResolvedValue(runtimeB);
    const turnB = await instance.adapter.sendTurn({ threadId: "overlap-b", text: "hello", cwd: b.directory });
    await vi.waitFor(() => expect(existsSync(b.reached)).toBe(true), { timeout: 10_000 });
    writeFileSync(a.release, "");
    await recorder.until((event) => event.type === "turn.completed" && event.turnId === turnA.turnId);
    expect(recorder.events.filter((event) => event.turnId === turnA.turnId).at(-1)).toMatchObject({ type: "turn.completed", ok: false, stopReason: "auth_required" });

    resolver.mockResolvedValue(runtimeA);
    expect((await instance.snapshot()).authenticated).toBe(false);
    resolver.mockResolvedValue(runtimeB);
    expect((await instance.snapshot()).authenticated).toBe(false);
    writeFileSync(b.release, "");
    await recorder.until((event) => event.type === "turn.completed" && event.turnId === turnB.turnId);
  }, 60_000);

  it("does not count a sign-in the runtime confirmed after its browser session was revoked", async () => {
    ensureDirs();
    const fake = fakeRuntime();
    const instance = await create("antigravity-revoked-start", fake.executable);
    const sessions = new ProviderAuthSessions();
    const pending = sessions.start(instance, "browser-1");
    sessions.revokeOwner("browser-1");
    await expect(pending).rejects.toMatchObject({ status: 409 });
    expect((await instance.snapshot()).authenticated).toBe(false);
  }, 60_000);

  it.each(STORED)("does not count a sign-in over $stored its browser cancelled, nor what its runtime writes and sends after the cancel", async ({ token }) => {
    ensureDirs();
    const fake = fakeRuntime();
    const instanceId = `antigravity-cancelled-${token ?? "none"}`;
    const runtime = confirmsOnRelease(fake.directory, refusedToken(instanceId, token));
    writeFileSync(fake.executable, runtime.source);
    const instance = await create(instanceId, fake.executable);
    const sessions = new ProviderAuthSessions();
    const spawn = procs.spawnCli;
    const children: ReturnType<typeof procs.spawnCli>[] = [];
    vi.spyOn(procs, "spawnCli").mockImplementation((...args) => {
      const child = spawn(...args);
      children.push(child);
      return child;
    });
    const started = await sessions.start(instance, "browser-1");
    expect(started).toMatchObject({ phase: "waiting" });
    expect(children).toHaveLength(1);
    const ended = new Promise<void>((resolve) => children[0]!.once("close", () => resolve()));
    await sessions.cancel(instance.instanceId, "browser-1", started.flowId!);

    // The runtime confirms only after the cancel closed Seira's side of the connection; once its process has closed,
    // everything it wrote has reached that connection.
    writeFileSync(runtime.release, "");
    await ended;
    expect(existsSync(runtime.confirmed)).toBe(true);
    expect(await sessions.status(instance.instanceId, "browser-1", started.flowId!)).toMatchObject({ phase: "cancelled" });
    expect((await instance.snapshot()).authenticated).toBe(false);
  }, 60_000);

  /** Asks for Google in its first process and, once the test writes `release`, writes a token when `oldWrites` and
   * confirms; every later process confirms at once, writing its own token first when `newWrites`. */
  function endedThenAgain(directory: string, tokenPath: string, oldWrites: boolean, newWrites: boolean) {
    const asked = JSON.stringify(join(directory, "asked"));
    const release = join(directory, "release");
    const confirmed = join(directory, "confirmed");
    const write = (fixture: string) => `writeFileSync(${JSON.stringify(tokenPath)}, JSON.stringify({ fixture: ${JSON.stringify(fixture)} }));`;
    const source = runtimeSource(`if (existsSync(${asked})) { ${newWrites ? write("the new sign-in") : ""} reply(message.id, { result: {} }); } else { writeFileSync(${asked}, ""); ${ASKS_FOR_SIGN_IN} const wait = setInterval(() => { if (!existsSync(${JSON.stringify(release)})) return; clearInterval(wait); ${oldWrites ? write("the ended sign-in") : ""} reply(message.id, { result: {} }); writeFileSync(${JSON.stringify(confirmed)}, ""); }, 10); }`)
      .replace("import { createInterface }", "import { existsSync, writeFileSync } from 'node:fs';\nimport { createInterface }");
    return { source, release, confirmed };
  }

  /** Every spawned runtime, whether the first had closed when each was spawned, and its close. Force-stopping does
   * nothing, so a runtime that was asked to stop keeps running until it exits by itself. */
  function watchRuntimes() {
    vi.spyOn(procs, "killCliTree").mockResolvedValue(false);
    const spawn = procs.spawnCli;
    const children: ChildProcess[] = [];
    const firstClosedAtSpawn: boolean[] = [];
    let firstClosed = false;
    let firstClose!: Promise<void>;
    vi.spyOn(procs, "spawnCli").mockImplementation((...args) => {
      firstClosedAtSpawn.push(firstClosed);
      const child = spawn(...args);
      if (!children.length) firstClose = new Promise((resolve) => child.once("close", () => {
        firstClosed = true;
        resolve();
      }));
      children.push(child);
      return child;
    });
    return { children, firstClosedAtSpawn, firstClosed: () => firstClosed, firstClose: () => firstClose };
  }

  /** A stored token makes the provider look up its models when it is created and after a sign-in is accepted. Those
   * lookups would run the same fake runtime, answer its first `authenticate` and spawn runtimes of their own, so here
   * they spawn nothing and only sign-ins run it. */
  function noModelLookups() {
    vi.spyOn(acp, "probeAntigravityModels").mockRejectedValue(new Error("no model lookup here"));
  }

  /** Resolves when a start on `tokenPath` begins waiting for the profile's earlier sign-in runtimes to exit. */
  function waitReached(tokenPath: string): Promise<void> {
    const wait = acp.antigravitySignInsStopped;
    return new Promise((reached) => {
      vi.spyOn(acp, "antigravitySignInsStopped").mockImplementation((path, timeoutMs) => {
        if (path === tokenPath) reached();
        return wait(path, timeoutMs);
      });
    });
  }

  it.each([
    { what: "cancelled, the old runtime writes nothing and a token stored before stays", replaced: false, oldWrites: false },
    { what: "cancelled, the old runtime writes a token late", replaced: false, oldWrites: true },
    { what: "its provider replaced under the same id, the old runtime writes nothing and a token stored before stays", replaced: true, oldWrites: false },
    { what: "its provider replaced under the same id, the old runtime writes a token late", replaced: true, oldWrites: true },
  ])("starts no new sign-in on the profile until the old one's runtime has exited, and none over a token that runtime wrote: $what", async ({ replaced, oldWrites }) => {
    ensureDirs();
    const fake = fakeRuntime();
    const instanceId = `antigravity-ended-again-${replaced}-${oldWrites}`;
    const tokenPath = antigravityTokenPath(instanceId);
    if (!oldWrites) storeToken(instanceId);
    const runtime = endedThenAgain(fake.directory, tokenPath, oldWrites, true);
    writeFileSync(fake.executable, runtime.source);
    noModelLookups();
    const old = await create(instanceId, fake.executable);
    const sessions = new ProviderAuthSessions();
    const runtimes = watchRuntimes();
    const started = await sessions.start(old, "browser-1");
    expect(started).toMatchObject({ phase: "waiting" });
    expect(runtimes.children).toHaveLength(1);

    let instance = old;
    if (replaced) {
      // As the registry does: the old provider is disposed, which does not wait for its sign-in runtime, then replaced.
      await old.dispose();
      sessions.clearInstance(instanceId);
      instance = await create(instanceId, fake.executable);
    } else {
      await sessions.cancel(instanceId, "browser-1", started.flowId!);
    }
    const reached = waitReached(tokenPath);
    const again = sessions.start(instance, "browser-1");
    again.catch(() => {});
    await reached;
    expect(runtimes.firstClosed()).toBe(false);
    expect(runtimes.children).toHaveLength(1);

    writeFileSync(runtime.release, "");
    await runtimes.firstClose();
    expect(existsSync(runtime.confirmed)).toBe(true);
    if (oldWrites) {
      await expect(again).rejects.toMatchObject({ status: 409, message: SET_ASIDE });
      expect(runtimes.children).toHaveLength(1);
      expect(JSON.parse(readFileSync(tokenPath, "utf8"))).toEqual({ fixture: "the ended sign-in" });
      expect((await instance.snapshot()).authenticated).toBe(false);
      await sessions.signOut(instance, "browser-1");
      expect(existsSync(tokenPath)).toBe(false);
      expect(await sessions.start(instance, "browser-1")).toMatchObject({ phase: "succeeded" });
      expect(JSON.parse(readFileSync(tokenPath, "utf8"))).toEqual({ fixture: "the new sign-in" });
    } else {
      expect(await again).toMatchObject({ phase: "succeeded" });
      expect(runtimes.firstClosedAtSpawn.slice(0, 2)).toEqual([false, true]);
      expect(JSON.parse(readFileSync(tokenPath, "utf8"))).toEqual({ fixture: "the new sign-in" });
    }
    expect((await instance.snapshot()).authenticated).toBe(true);
  }, 60_000);

  it.each([
    { when: "while no sign-in holds the profile", during: false },
    { when: "while a sign-in holds the profile", during: true },
  ])("never removes a token that changed outside a sign-in's runtime $when, and counts it only once a sign-in is accepted", async ({ during }) => {
    ensureDirs();
    const fake = fakeRuntime();
    const instanceId = `antigravity-refreshed-${during}`;
    const tokenPath = storeToken(instanceId);
    const runtime = endedThenAgain(fake.directory, tokenPath, false, false);
    writeFileSync(fake.executable, runtime.source);
    noModelLookups();
    const instance = await create(instanceId, fake.executable);
    const sessions = new ProviderAuthSessions();
    const runtimes = watchRuntimes();
    const started = await sessions.start(instance, "browser-1");
    expect(started).toMatchObject({ phase: "waiting" });
    // A turn or a model lookup started before the sign-in refreshes the stored token.
    const refresh = () => writeFileSync(tokenPath, JSON.stringify({ fixture: "a refresh" }));
    if (during) refresh();
    await sessions.cancel(instanceId, "browser-1", started.flowId!);
    writeFileSync(runtime.release, "");
    await runtimes.firstClose();
    await acp.antigravitySignInsStopped(tokenPath, 60_000);
    if (!during) refresh();

    expect((await instance.snapshot()).authenticated).toBe(false);
    const again = sessions.start(instance, "browser-1");
    if (during) await expect(again).rejects.toMatchObject({ status: 409, message: SET_ASIDE });
    else expect(await again).toMatchObject({ phase: "succeeded" });
    expect(runtimes.children).toHaveLength(during ? 1 : 2);
    expect(JSON.parse(readFileSync(tokenPath, "utf8"))).toEqual({ fixture: "a refresh" });
    expect((await instance.snapshot()).authenticated).toBe(!during);
  }, 60_000);

  it("does not read signed in from a profile alone, without a stored token or a confirmed sign-in", async () => {
    const fake = fakeRuntime();
    const runtime = await resolveAntigravityRuntime(fake.executable);
    const profile = await prepareAntigravityProfile({ instanceId: "never-signed-in", runtime, baseDir: fake.directory });
    expect(await antigravityProfileAuthenticated(profile)).toBe(false);
  });

  it.each([
    { entry: "a folder", store: (path: string) => mkdirSync(path) },
    { entry: "a file over 1 MiB", store: (path: string) => writeFileSync(path, Buffer.alloc(1024 * 1024 + 1, 0x20)) },
  ])("counts a sign-in confirmed without a token when the token's place holds $entry it cannot read as one", async ({ store }) => {
    const fake = fakeRuntime();
    const runtime = await resolveAntigravityRuntime(fake.executable);
    const profile = await prepareAntigravityProfile({ instanceId: "unusable-token", runtime, baseDir: fake.directory });
    store(profile.tokenPath);
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(false);

    confirmAntigravitySignIn(profile.tokenPath, {}, runtime);
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(true);
    expect(await antigravityProfileAuthenticated(profile)).toBe(false);
  });

  it("counts a sign-in confirmed without a token when a stored token turns into a folder as it is opened", async () => {
    const fake = fakeRuntime();
    const runtime = await resolveAntigravityRuntime(fake.executable);
    const profile = await prepareAntigravityProfile({ instanceId: "swapped-token", runtime, baseDir: fake.directory });
    writeFileSync(profile.tokenPath, "{}");
    vi.mocked(openSync).mockImplementation((path, ...rest) => {
      if (path === profile.tokenPath && !statSync(path).isDirectory()) {
        rmSync(path);
        mkdirSync(path);
      }
      return realOpenSync(path, ...rest);
    });

    confirmAntigravitySignIn(profile.tokenPath, {}, runtime);
    expect(statSync(profile.tokenPath).isDirectory()).toBe(true);
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(true);
    expect(await antigravityProfileAuthenticated(profile)).toBe(false);
  });

  it.each([
    [{ code: -32000, message: "Authentication required" }, true],
    [{ code: -32000, message: "Internal", data: { reason: "UNAUTHENTICATED" } }, true],
    [{ code: -32000, message: "Request failed", data: "Please sign in again" }, true],
    [{ code: -32000, message: "Server overloaded" }, false],
    [{ code: -32000 }, false],
    [{ code: -32603, message: "Authentication required" }, false],
    [null, false],
  ])("reads a sign-in request only where the error's code and words agree (%j)", (error, expected) => {
    expect(antigravitySignInError(error)).toBe(expected);
  });

  it("stops a model lookup the same way instead of waiting on a link nobody sees", async () => {
    const fake = fakeRuntime(runtimeSource(ASKS_FOR_SIGN_IN));
    const runtime = await resolveAntigravityRuntime(fake.executable);
    const profile = await prepareAntigravityProfile({ instanceId: "lookup", runtime, baseDir: fake.directory });
    writeFileSync(profile.tokenPath, "{}");
    await expect(probeAntigravityModels({ runtime, profile, fallbackDefault: "gemini" })).rejects.toThrow("asked for a new Google sign-in");
    expect(await antigravityProfileAuthenticated(profile)).toBe(false);
  }, 60_000);

  const MODEL_LOOKUP_FAILURES: Array<{ failure: string; onSessionNew: string; error: RegExp; signedIn: boolean }> = [
    { failure: "refuses the account", onSessionNew: "reply(message.id, { error: { code: -32000, message: 'Authentication required' } });", error: /Authentication required/u, signedIn: false },
    { failure: "fails for another reason", onSessionNew: "reply(message.id, { error: { code: -32000, message: 'Server overloaded' } });", error: /Server overloaded/u, signedIn: true },
    { failure: "does not answer in time", onSessionNew: "", error: /timed out/u, signedIn: true },
  ];

  it.each(MODEL_LOOKUP_FAILURES)("after a model lookup the runtime $failure, a confirmed sign-in still counts: $signedIn", async ({ onSessionNew, error, signedIn }) => {
    const fake = fakeRuntime(runtimeSource("reply(message.id, { result: {} });")
      .replace("else reply(", `else if (message.method === 'session/new') { ${onSessionNew} }\n  else reply(`));
    const runtime = await resolveAntigravityRuntime(fake.executable);
    const profile = await prepareAntigravityProfile({ instanceId: "lookup-confirmed", runtime, baseDir: fake.directory });
    confirmAntigravitySignIn(profile.tokenPath, {}, runtime);
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(true);
    await expect(probeAntigravityModels({ runtime, profile, fallbackDefault: "gemini", timeoutMs: 2_000 })).rejects.toThrow(error);
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(signedIn);
  }, 60_000);

  it.each([
    { refusing: "another runtime", byA: false },
    { refusing: "the runtime that signed in", byA: true },
  ])("a model lookup on $refusing that refuses the stored token ends a sign-in confirmed without a token only if it is that runtime's", async ({ byA }) => {
    const refuses = runtimeSource("reply(message.id, { result: {} });")
      .replace("else reply(", "else if (message.method === 'session/new') reply(message.id, { error: { code: -32000, message: 'Authentication required' } });\n  else reply(");
    const a = fakeRuntime(refuses);
    const b = fakeRuntime(refuses);
    const runtimeA = await resolveAntigravityRuntime(a.executable);
    const runtimeB = await resolveAntigravityRuntime(b.executable);
    const profileA = await prepareAntigravityProfile({ instanceId: "refused-elsewhere", runtime: runtimeA, baseDir: a.directory });
    const profileB = await prepareAntigravityProfile({ instanceId: "refused-elsewhere", runtime: runtimeB, baseDir: a.directory });
    expect(profileB.tokenPath).toBe(profileA.tokenPath);
    confirmAntigravitySignIn(profileA.tokenPath, {}, runtimeA);
    acceptSignIn(profileA.tokenPath, runtimeA);
    expect(await antigravityProfileAuthenticated(profileB, runtimeB)).toBe(true);

    const refusing = byA ? { runtime: runtimeA, profile: profileA } : { runtime: runtimeB, profile: profileB };
    await expect(probeAntigravityModels({ ...refusing, fallbackDefault: "gemini", timeoutMs: 5_000 })).rejects.toThrow(/Authentication required/u);
    expect(await antigravityProfileAuthenticated(profileA, runtimeA)).toBe(!byA);
    expect(await antigravityProfileAuthenticated(profileB, runtimeB)).toBe(false);
  }, 60_000);

  const MODELS = "{ sessionId: 'survey', configOptions: [{ id: 'model', type: 'select', currentValue: 'gemini', options: [{ value: 'gemini', name: 'Gemini' }, { value: 'other', name: 'Other' }] }] }";
  it.each([
    { failure: "refuses the account", onSetConfig: "reply(message.id, { error: { code: -32000, message: 'Authentication required' } });", signedIn: false },
    // The sign-in link alone, on stderr, while the model switch waits for an answer that never comes.
    { failure: "asks for a new sign-in", onSetConfig: ASKS_FOR_SIGN_IN, signedIn: false },
    { failure: "fails for another reason", onSetConfig: "reply(message.id, { error: { code: -32000, message: 'Server overloaded' } });", signedIn: true },
  ])("after the runtime $failure while the lookup tries each model, a confirmed sign-in still counts: $signedIn", async ({ onSetConfig, signedIn }) => {
    const fake = fakeRuntime(runtimeSource("reply(message.id, { result: {} });")
      .replace("else reply(", `else if (message.method === 'session/new') reply(message.id, { result: ${MODELS} });\n  else if (message.method === 'session/set_config_option') { ${onSetConfig} }\n  else reply(`));
    const runtime = await resolveAntigravityRuntime(fake.executable);
    const profile = await prepareAntigravityProfile({ instanceId: "survey-confirmed", runtime, baseDir: fake.directory });
    confirmAntigravitySignIn(profile.tokenPath, {}, runtime);
    // The lookup keeps the models it found without their variants either way.
    expect((await probeAntigravityModels({ runtime, profile, fallbackDefault: "gemini", timeoutMs: 5_000 })).options.map((option) => option.id))
      .toEqual(["gemini", "other"]);
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(signedIn);
  }, 60_000);

  /** Holds the first `held` request until the test lets it go, then refuses the account, and marks `switchedAgain` when
   * a model switch comes after that refusal; the lookup finds both models otherwise. */
  function refusesWhenReleased(directory: string, held: "session/new" | "session/set_config_option") {
    const reached = join(directory, "reached");
    const release = join(directory, "release");
    const switchedAgain = join(directory, "switched-again");
    const source = runtimeSource("reply(message.id, { result: {} });")
      .replace("import { createInterface }", "import { existsSync, writeFileSync } from 'node:fs';\nimport { createInterface }")
      .replace("createInterface({", "let holds = 0;\ncreateInterface({")
      .replace("else reply(", `else if (message.method === 'session/set_config_option' && holds > 0) { writeFileSync(${JSON.stringify(switchedAgain)}, ''); reply(message.id, { result: {} }); }
  else if (message.method === ${JSON.stringify(held)}) { holds += 1; writeFileSync(${JSON.stringify(reached)}, ''); const wait = setInterval(() => { if (!existsSync(${JSON.stringify(release)})) return; clearInterval(wait); reply(message.id, { error: { code: -32000, message: 'Authentication required' } }); }, 10); }
  else if (message.method === 'session/new') reply(message.id, { result: ${MODELS} });
  else reply(`);
    return { source, reached, release, switchedAgain };
  }

  it.each([
    { replacement: "a sign-in without a token", held: "session/set_config_option", stored: false, newToken: false, accepted: true },
    { replacement: "a sign-in that stores a new token", held: "session/set_config_option", stored: false, newToken: true, accepted: true },
    { replacement: "a sign-in that keeps the stored token as it was", held: "session/set_config_option", stored: true, newToken: false, accepted: true },
    { replacement: "a sign-in without a token, the refusal coming at session/new", held: "session/new", stored: false, newToken: false, accepted: true },
    // No sign-in is accepted, so the token the runtime wrote again is not the accepted one.
    { replacement: "a token the runtime wrote again, with no sign-in accepted", held: "session/set_config_option", stored: true, newToken: true, accepted: false },
  ] as const)("reads $replacement as signed in only when accepted, while a lookup begun before it reads a refusal", async ({ held, stored, newToken, accepted }) => {
    const directory = mkdtempSync(join(tmpdir(), "seira-antigravity-held-"));
    scratch.push(directory);
    const fixture = refusesWhenReleased(directory, held);
    const fake = fakeRuntime(fixture.source);
    const runtime = await resolveAntigravityRuntime(fake.executable);
    const profile = await prepareAntigravityProfile({ instanceId: "survey-replaced", runtime, baseDir: fake.directory });
    const owner = {};
    if (stored) writeFileSync(profile.tokenPath, "{}");
    else confirmAntigravitySignIn(profile.tokenPath, owner, runtime);
    const lookup = probeAntigravityModels({ runtime, profile, fallbackDefault: "gemini", timeoutMs: 10_000 });
    lookup.catch(() => {});
    await vi.waitFor(() => expect(existsSync(fixture.reached)).toBe(true), { timeout: 10_000 });

    if (newToken) writeFileSync(profile.tokenPath, JSON.stringify({ fixture: "a new sign-in" }));
    if (accepted) confirmAntigravitySignIn(profile.tokenPath, owner, runtime);
    writeFileSync(fixture.release, "");
    if (held === "session/new") await expect(lookup).rejects.toThrow(/Authentication required/u);
    else {
      expect((await lookup).options.map((option) => option.id)).toEqual(["gemini", "other"]);
      expect(existsSync(fixture.switchedAgain)).toBe(true);
    }
    expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(accepted);
    if (existsSync(profile.tokenPath)) {
      rmSync(profile.tokenPath);
      expect(await antigravityProfileAuthenticated(profile, runtime)).toBe(false);
    }
  }, 60_000);
});

describe("signing out of Antigravity", () => {
  it("forgets the sign-in at once and stops the account's running runtime", async () => {
    ensureDirs();
    const fake = fakeRuntime();
    const instanceId = "antigravity-pooled";
    const token = storeToken(instanceId);
    const children: ChildProcess[] = [];
    const spawn = procs.spawnCli;
    vi.spyOn(procs, "spawnCli").mockImplementation((...args) => {
      const child = spawn(...args);
      if (args[2]?.cwd === fake.directory) children.push(child);
      return child;
    });
    const instance = await create(instanceId, fake.executable, { FAKE_ACP_MODELS: "gemini-3.8-flash", FAKE_ACP_MODES: "default,yolo" });
    const recorder = recordEvents(instance.adapter);
    const { turnId } = await instance.adapter.sendTurn({ threadId: "pooled", text: "hello", approvalMode: "full", cwd: fake.directory });
    await recorder.until((event) => event.type === "turn.completed" && event.turnId === turnId);
    expect(recorder.events.at(-1)).toMatchObject({ type: "turn.completed", ok: true });
    expect(children).toHaveLength(1);
    expect(children[0]!.exitCode).toBeNull();

    const started = Date.now();
    await instance.signOut!();
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(existsSync(token)).toBe(false);
    expect((await instance.snapshot()).authenticated).toBe(false);
    await vi.waitFor(() => expect(children[0]!.exitCode !== null || children[0]!.signalCode !== null).toBe(true), { timeout: 15_000 });
    expect(existsSync(token)).toBe(false);
  }, 90_000);
});

describe("the session setup for releases that write a workflow skill file", () => {
  it.each(["1.4.2", "1.4.3", "1.4.5", "agy_acp_server_1.4.3"])("turns run_workflow off on %s", (version) => {
    expect(antigravitySessionSetup({ agentInfo: { version } })).toEqual({ _meta: { antigravity: { disabledTools: ["run_workflow"] } } });
  });

  it.each(["1.4.1", "1.4.6", "1.4.20", "1.5.1", "1.1.1", "2.4.3", "", undefined, 143])("sends nothing on %s", (version) => {
    expect(antigravitySessionSetup({ agentInfo: { version } })).toEqual({});
  });

  it("rides the turn's session/new on the pinned release and not on another", async () => {
    ensureDirs();
    for (const [version, meta] of [["1.4.3", { antigravity: { disabledTools: ["run_workflow"] } }], ["1.1.1", undefined]] as const) {
      const fake = fakeRuntime();
      const dump = join(fake.directory, "dump.json");
      const instanceId = `antigravity-meta-${version}`;
      storeToken(instanceId);
      const instance = await create(instanceId, fake.executable, {
        FAKE_ACP_MODELS: "gemini-3.8-flash", FAKE_ACP_DUMP: dump, FAKE_ACP_AGENT_NAME: "Google Antigravity", FAKE_ACP_AGENT_VERSION: version,
      });
      const recorder = recordEvents(instance.adapter);
      const { turnId } = await instance.adapter.sendTurn({ threadId: `meta-${version}`, text: "hello", approvalMode: "full", cwd: fake.directory });
      await recorder.until((event) => event.type === "turn.completed" && event.turnId === turnId);
      expect(JSON.parse(readFileSync(`${dump}.session.json`, "utf8"))._meta).toEqual(meta);
    }
  }, 90_000);
});

describe("the Google sign-in's state", () => {
  async function signIn(instanceId: string, source: string | Buffer) {
    const fake = fakeRuntime(String(source));
    const runtime = await resolveAntigravityRuntime(fake.executable);
    const profile = await prepareAntigravityProfile({ instanceId, runtime, baseDir: fake.directory });
    const signedIn = vi.fn();
    const controller = new AntigravityAuthController(signedIn);
    return { controller, signedIn, profile, flow: await controller.start(runtime, profile) };
  }

  it("is waiting until the redirect is accepted, verifying after, and succeeded once Google finishes", async () => {
    const hold = runtimeSource(`${ASKS_FOR_SIGN_IN} process.stdin.on('data', () => {});`);
    const { controller, flow } = await signIn("state-waiting", hold);
    try {
      expect(await controller.get(flow.flowId!)).toMatchObject({ phase: "waiting", flowId: flow.flowId, authorizationUrl: null });
      expect(await controller.get("another-flow")).toMatchObject({ phase: "expired", message: "Google sign-in expired. Start sign-in again." });
    } finally {
      controller.cancel();
    }
    expect(await controller.get(flow.flowId!)).toMatchObject({ phase: "cancelled", message: "Google sign-in was cancelled." });

    const done = await signIn("state-done", readFileSync(FAKE_SIGNIN));
    const redirect = new URL(done.flow.authorizationUrl!).searchParams.get("redirect_uri")!;
    await done.controller.complete(done.flow.flowId!, `${redirect}?state=fixture&code=pasted`);
    expect(await done.controller.get(done.flow.flowId!)).toMatchObject({ phase: "succeeded" });
    expect(done.signedIn).toHaveBeenCalledOnce();
  }, 60_000);

  it("refuses a second redirect once one was accepted", async () => {
    const slow = String(readFileSync(FAKE_SIGNIN)).replace("if (pending !== null) reply(pending, {});", "setTimeout(() => reply(pending, {}), 1_500);");
    const { controller, flow, signedIn } = await signIn("state-twice", slow);
    try {
      const redirect = new URL(flow.authorizationUrl!).searchParams.get("redirect_uri")!;
      const first = controller.complete(flow.flowId!, `${redirect}?state=fixture&code=first`);
      await vi.waitFor(async () => expect((await controller.get(flow.flowId!)).phase).toBe("verifying"));
      await expect(controller.complete(flow.flowId!, `${redirect}?state=fixture&code=second`))
        .rejects.toThrow("The sign-in response was already sent. Wait for Google to finish.");
      await first;
      expect(signedIn).toHaveBeenCalledOnce();
    } finally {
      controller.cancel();
    }
  }, 60_000);

  it("lets a redirect that fails validation or delivery be sent again", async () => {
    const { controller, flow } = await signIn("state-undelivered", runtimeSource(ASKS_FOR_SIGN_IN));
    try {
      await expect(controller.complete(flow.flowId!, "http://127.0.0.1:54321/?state=wrong&code=x")).rejects.toThrow("does not belong");
      expect((await controller.get(flow.flowId!)).phase).toBe("waiting");
      for (const attempt of [1, 2]) {
        await expect(controller.complete(flow.flowId!, `http://127.0.0.1:54321/?state=fixture&code=${attempt}`))
          .rejects.toThrow("Could not deliver the sign-in response.");
        expect((await controller.get(flow.flowId!)).phase).toBe("waiting");
      }
    } finally {
      controller.cancel();
    }
  }, 60_000);

  it("still succeeds when the redirect is pasted after the browser already delivered it", async () => {
    const closes = String(readFileSync(FAKE_SIGNIN)).replace("if (pending !== null) reply(pending, {});", "callback.close(); setTimeout(() => reply(pending, {}), 1_500);");
    const { controller, flow, signedIn, profile } = await signIn("state-browser-first", closes);
    try {
      const redirect = `${new URL(flow.authorizationUrl!).searchParams.get("redirect_uri")!}?state=fixture&code=browser`;
      expect((await fetch(redirect, { headers: { connection: "close" } })).status).toBe(200);
      await expect(controller.complete(flow.flowId!, redirect)).rejects.toThrow("Could not deliver the sign-in response.");
      await vi.waitFor(async () => expect((await controller.get(flow.flowId!)).phase).toBe("succeeded"), { timeout: 10_000 });
      expect(signedIn).toHaveBeenCalledOnce();
      expect(existsSync(profile.tokenPath)).toBe(true);
    } finally {
      controller.cancel();
    }
  }, 60_000);

  it.each([
    ["SUBSCRIPTION_REQUIRED: code 4/0Aprivate", "Google requires an eligible Antigravity subscription for this account."],
    ["access_denied", "Google sign-in was not approved. Start sign-in again."],
    ["boom code=4/0Aprivate", "Google sign-in failed. Start sign-in again."],
  ])("reports a failure as a fixed line, never the runtime's words (%s)", async (words, line) => {
    const fails = runtimeSource(`${ASKS_FOR_SIGN_IN} setTimeout(() => reply(message.id, { error: { code: -1, message: ${JSON.stringify(words)} } }), 200);`);
    const { controller, flow, signedIn } = await signIn("state-failed", fails);
    await vi.waitFor(async () => expect(await controller.get(flow.flowId!)).toMatchObject({ phase: "failed", message: line }));
    expect(signedIn).not.toHaveBeenCalled();
  }, 60_000);

  it("answers a start that an earlier sign-in runtime on the profile outlives with a fixed line to try again, spawns nothing, and starts once that runtime has exited", async () => {
    vi.spyOn(procs, "killCliTree").mockResolvedValue(false);
    const spawn = procs.spawnCli;
    const children: ChildProcess[] = [];
    vi.spyOn(procs, "spawnCli").mockImplementation((...args) => {
      const child = spawn(...args);
      children.push(child);
      return child;
    });
    const fake = fakeRuntime();
    const stop = join(fake.directory, "stop");
    writeFileSync(fake.executable, runtimeSource(`${ASKS_FOR_SIGN_IN} setInterval(() => { if (existsSync(${JSON.stringify(stop)})) process.exit(0); }, 10);`)
      .replace("import { createInterface }", "import { existsSync } from 'node:fs';\nimport { createInterface }"));
    const runtime = await resolveAntigravityRuntime(fake.executable);
    const profile = await prepareAntigravityProfile({ instanceId: "state-outlived", runtime, baseDir: fake.directory });
    const first = new AntigravityAuthController();
    expect(await first.start(runtime, profile)).toMatchObject({ phase: "waiting" });
    // As a provider disposed with its sign-in under way: cancelled, and its runtime asked to stop but still running.
    first.cancel();
    const second = new AntigravityAuthController(undefined, 50);
    await expect(second.start(runtime, profile)).rejects.toMatchObject({ status: 409, message: STILL_STOPPING });
    expect(children).toHaveLength(1);
    expect(children[0]!.exitCode === null && children[0]!.signalCode === null).toBe(true);

    const closed = new Promise<void>((resolve) => children[0]!.once("close", () => resolve()));
    writeFileSync(stop, "");
    await closed;
    rmSync(stop);
    try {
      expect(await second.start(runtime, profile)).toMatchObject({ phase: "waiting" });
      expect(children).toHaveLength(2);
    } finally {
      second.cancel();
      writeFileSync(stop, "");
    }
  }, 60_000);

  it("expires after five minutes and says so", async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { controller, flow } = await signIn("state-expired", runtimeSource(ASKS_FOR_SIGN_IN));
    try {
      expect(Date.parse(flow.expiresAt!) - Date.now()).toBeLessThanOrEqual(5 * 60_000);
      await vi.advanceTimersByTimeAsync(5 * 60_000 + 1_000);
      vi.useRealTimers();
      await vi.waitFor(async () => expect(await controller.get(flow.flowId!))
        .toMatchObject({ phase: "expired", message: "Google sign-in expired. Start sign-in again." }));
      await expect(controller.complete(flow.flowId!, "http://127.0.0.1:54321/?state=fixture&code=x")).rejects.toThrow("no longer active");
    } finally {
      vi.useRealTimers();
      controller.cancel();
    }
  }, 60_000);

  it("is readable through the status call by the browser that started it, as a callback-url sign-in", async () => {
    ensureDirs();
    const fake = fakeRuntime(runtimeSource(ASKS_FOR_SIGN_IN));
    const instance = await create("antigravity-status", fake.executable);
    expect(instance.authenticationMethod).toBe("callback-url");
    const sessions = new ProviderAuthSessions();
    const started = await sessions.start(instance, "browser-1");
    expect(await sessions.status(instance.instanceId, "browser-1", started.flowId!)).toMatchObject({ phase: "waiting" });
    await expect(sessions.status(instance.instanceId, "browser-2", started.flowId!)).rejects.toMatchObject({ status: 404 });
    await sessions.cancel(instance.instanceId, "browser-1", started.flowId!);
    expect(await sessions.status(instance.instanceId, "browser-1", started.flowId!)).toMatchObject({ phase: "cancelled" });
  }, 60_000);
});

describe("the runtime's launch environment", () => {
  it("drops an inherited crash-reporter pipe and, on Linux, names a certificate bundle that exists", async () => {
    const fake = fakeRuntime();
    const runtime = await resolveAntigravityRuntime(fake.executable);
    const profile = await prepareAntigravityProfile({
      instanceId: "environment", runtime, baseDir: fake.directory, baseEnv: { PATH: process.env.PATH, CHROME_CRASHPAD_PIPE_NAME: "gone" },
    });
    expect(profile.environment.CHROME_CRASHPAD_PIPE_NAME).toBeUndefined();
    const present = (path: string) => path === "/etc/ssl/certs/ca-certificates.crt" || path === "/nix/store/certs.crt";
    expect(linuxCaBundle({}, present)).toBe("/etc/ssl/certs/ca-certificates.crt");
    expect(linuxCaBundle({ NIX_SSL_CERT_FILE: "/nix/store/certs.crt" }, present)).toBe("/nix/store/certs.crt");
    expect(linuxCaBundle({ NIX_SSL_CERT_FILE: "relative/certs.crt" }, () => true)).toBe("/etc/ssl/certs/ca-bundle.crt");
    expect(linuxCaBundle({ SSL_CERT_FILE: "/own.crt" }, present)).toBeUndefined();
    expect(linuxCaBundle({ SSL_CERT_DIR: "/own" }, present)).toBeUndefined();
    expect(linuxCaBundle({}, () => false)).toBeUndefined();
  });

  describe("the browser helper check before a sign-in may start", () => {
    async function helperProfile() {
      const fake = fakeRuntime();
      const runtime = await resolveAntigravityRuntime(fake.executable);
      return { fake, profile: await prepareAntigravityProfile({ instanceId: "helper", runtime, baseDir: fake.directory }) };
    }
    /** The app's own program as the helper, with a script loaded before the helper's. */
    function preloading(fake: { directory: string }, profile: { environment: NodeJS.ProcessEnv }, script: string) {
      const preload = join(fake.directory, "preload.cjs");
      writeFileSync(preload, script);
      return { ...profile.environment, NODE_OPTIONS: `--require "${preload.replaceAll("\\", "/")}"` };
    }

    it("passes the program the app runs on, started as the runtime starts it", async () => {
      const { profile } = await helperProfile();
      expect(await antigravityBrowserHelperProblem(profile.environment, process.execPath)).toBeNull();
      await expect(verifyAntigravityBrowserHelper(profile)).resolves.toBeUndefined();
    }, 60_000);

    it("passes when the link is one stderr line among others", async () => {
      const { fake, profile } = await helperProfile();
      const environment = preloading(fake, profile, "process.stderr.write('(node) a warning the runtime also prints\\n');");
      expect(await antigravityBrowserHelperProblem(environment, process.execPath)).toBeNull();
    }, 60_000);

    it("names the reason when the helper keeps the link or stops with an error", async () => {
      const { fake, profile } = await helperProfile();
      expect(await antigravityBrowserHelperProblem(preloading(fake, profile, "console.log('opened a browser'); process.exit(0);"), process.execPath))
        .toBe("it did not hand the sign-in link to the app");
      expect(await antigravityBrowserHelperProblem(preloading(fake, profile, "process.exit(3);"), process.execPath)).toBe("it stopped with an error");
    }, 60_000);

    it("turns a helper that cannot be started into the same message, never a raw spawn error", async () => {
      const { fake, profile } = await helperProfile();
      const absent = join(fake.directory, "absent");
      expect(await antigravityBrowserHelperProblem(profile.environment, absent)).toBe("it could not be started");
      await expect(verifyAntigravityBrowserHelper(profile, absent)).rejects.toThrow(
        "Google sign-in cannot start: the helper that passes the sign-in link to Seira failed a check (it could not be started).");
      const script = join(fake.directory, process.platform === "win32" ? "helper.cmd" : "helper.txt");
      writeFileSync(script, "not a program\n");
      expect(await antigravityBrowserHelperProblem(profile.environment, script)).toBe("it could not be started");
    }, 60_000);
  });
});
