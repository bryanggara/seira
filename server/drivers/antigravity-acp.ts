// Google's Antigravity ACP server as a child process: its isolated profile and launch environment, the sign-in link it
// announces, the redirect it waits for, and its model catalog.
//
// Adapted from pingdotgg/t3code@b9bc03869e, MIT License, Copyright (c) 2026
// T3 Tools Inc. (full text in third_party/t3-code/LICENSE); modified:
//   - apps/server/src/provider/antigravityAuthSupport.ts:56-84, 196-233,
//     336-411, 500-531 (the browser helper and its check, the launch
//     environment, the Linux certificate bundle, and the sign-in link's
//     validation);
//   - apps/server/src/provider/antigravityCallback.ts (the redirect's
//     validation and delivery);
//   - apps/server/src/provider/acp/AntigravityAcpSupport.ts:55-79, 108-121
//     (the session setup for releases that write a workflow skill file);
//   - apps/server/src/provider/acp/AntigravityAcpSupport.ts:89-90, 123-129
//     at b732621b51 (the client name by runtime version).
// The temp folder stays one per instance, the redirect can go through a relay into a boxed runtime, and startup waits
// while a Windows unpack is still growing.
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, openSync, readSync, type Stats } from "node:fs";
import { lstat, mkdir, mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";

import { DATA_DIR, stripWorkspaceCredentialEnv } from "../config.ts";
import { writeFileAtomic } from "../atomic.ts";
import { killCliTree, spawnCli } from "../procs.ts";
import { ownNode } from "../proxy-paths.ts";
import { readSignInState, writeSignInState } from "./antigravity-sign-in-state.ts";
import { PublicError } from "../public-error.ts";
import type { BoxRelay } from "../bot-box/relay.ts";
import type { ModelCatalog } from "../contracts.ts";
import type { ChildProcess } from "node:child_process";
import type { AntigravityRuntime } from "./antigravity-runtime.ts";
import { acpVariantOption, surveyModelVariants } from "./acp/config-options.ts";
import { StderrTail, exitDetail } from "./acp/exit-report.ts";
import {
  VERIFICATION_TEMP_KEY,
  antigravityTempDir,
  folderBytes,
  setAntigravityTempEnvironment,
  sweepAntigravityTemp,
} from "./antigravity-temp.ts";

// Printed on stderr by Google's server, not stdout.
export const ANTIGRAVITY_AUTH_PREFIX = "Open the following link to authenticate the ACP server: ";
// Google's packaged server can take tens of seconds to cold-start, especially on Windows.
export const STARTUP_TIMEOUT_MS = 90_000;
// The Windows runtime is silent while it unpacks ~1 GB into TEMP, which antivirus scanning can stretch past one window:
// startup gets another window while that folder grows, up to this cap.
const STARTUP_CAP_MS = 5 * 60_000;
const UNPACK_COUNT_BUDGET_MS = 5_000;
// A new session names thinking levels only for its current model, so discovery switches through the rest (~1.5 s each).
const VARIANT_SURVEY_MS = 15_000;
const MAX_PROTOCOL_LINE_BYTES = 16 * 1024 * 1024;
// Past the 16 KiB ceiling parseAntigravityAuthorizationUrl accepts, so no partial link is dropped.
const MAX_DIAGNOSTIC_LINE_CHARS = 64 * 1024;
// A forced stop on Windows skips the runtime's cleanup of what it unpacked; exiting on its own removes it.
const GRACEFUL_EXIT_MS = 5_000;

export interface AntigravityProfile {
  directory: string;
  tokenPath: string;
  environment: NodeJS.ProcessEnv;
  tempDirectory?: string;
}

const REMOVED_ENVIRONMENT_KEYS = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "AGY_ACP_CCPA_PROJECT",
  "AGY_ACP_ENABLE_OAUTH",
  "AGY_ACP_DEFAULT_MODEL",
  "GEMINI_HOME",
  "AGY_ACP_FORCE_FILE_STORAGE",
  "ANTIGRAVITY_HARNESS_PATH",
  "BROWSER",
  "PYTHONUNBUFFERED",
  "ELECTRON_RUN_AS_NODE",
  // An inherited pipe whose owner exited makes Electron-as-Node print Crashpad errors to stderr.
  "CHROME_CRASHPAD_PIPE_NAME",
]);

const BROWSER_MARKER = "__SEIRA_ANTIGRAVITY_AUTH_URL__";
const browserHelperSource =
  `process.stderr.on("error",()=>process.exit(0)).write(` +
  `"${BROWSER_MARKER}"+JSON.stringify(process.argv[1])+"\\n",` +
  `()=>process.exit(0))`;

const BROWSER_PREFLIGHT_URL = "https://example.invalid/seira-antigravity-browser-preflight";
const BROWSER_PREFLIGHT_MS = 30_000;
const verifiedBrowserHelpers = new Set<string>();

/** Bundled Python may look for certificates at paths absent on this distribution. */
const LINUX_CA_BUNDLES = [
  "/etc/ssl/certs/ca-bundle.crt",
  "/etc/ssl/certs/ca-certificates.crt",
  "/etc/pki/tls/certs/ca-bundle.crt",
  "/etc/ssl/cert.pem",
];

/** Absolute, since the runtime resolves a relative path against the bot's folder. */
export function linuxCaBundle(env: NodeJS.ProcessEnv, exists: (path: string) => boolean = existsSync): string | undefined {
  if (env.SSL_CERT_FILE !== undefined || env.SSL_CERT_DIR !== undefined) return undefined;
  return [env.NIX_SSL_CERT_FILE, ...LINUX_CA_BUNDLES].find((candidate) => candidate && isAbsolute(candidate) && exists(candidate));
}

/** A sign-in must hand its link to the app and never open a browser on the server: run the helper once the way the
 * runtime will, and refuse the sign-in unless it prints the marked link. Other stderr lines (a runtime warning) pass. */
/** Why the helper fails the check, or null when it passes. The helper is a program started without a shell; one that
 * cannot be started that way (Windows refuses a script with EINVAL) is a reason like any other. */
export function antigravityBrowserHelperProblem(environment: NodeJS.ProcessEnv, helper: string): Promise<string | null> {
  return new Promise((resolveRun) => {
    try {
      execFile(helper, ["-e", browserHelperSource, "--", BROWSER_PREFLIGHT_URL],
        { env: environment, timeout: BROWSER_PREFLIGHT_MS, maxBuffer: 64 * 1024, windowsHide: true },
        (error, _stdout, stderr) => {
          if (error) return resolveRun(error.killed ? "it did not answer in 30 seconds" : typeof error.code === "string" ? "it could not be started" : "it stopped with an error");
          const marked = String(stderr).split(/\r?\n/u).includes(`${BROWSER_MARKER}"${BROWSER_PREFLIGHT_URL}"`);
          resolveRun(marked ? null : "it did not hand the sign-in link to the app");
        }).once("error", () => resolveRun("it could not be started"));
    } catch {
      resolveRun("it could not be started");
    }
  });
}

export async function verifyAntigravityBrowserHelper(profile: AntigravityProfile, executable = ownNode()): Promise<void> {
  const helper = process.platform === "win32" ? executable.replaceAll("\\", "/") : executable;
  if (verifiedBrowserHelpers.has(helper)) return;
  const reason = await antigravityBrowserHelperProblem(profile.environment, helper);
  if (reason) {
    throw new Error(`Google sign-in cannot start: the helper that passes the sign-in link to Seira failed a check (${reason}). Restart Seira and try again. If it keeps failing, share this message.`);
  }
  verifiedBrowserHelpers.add(helper);
}

function quoteBrowserArgument(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function takeLines(buffer: string): { lines: string[]; rest: string } {
  const parts = buffer.split("\n");
  const rest = parts.pop() ?? "";
  return { lines: parts.map((line) => line.replace(/\r$/u, "")), rest };
}

/** Only fixed, allowlisted hints leave stderr: native output can carry OAuth codes in any format. */
function startupHint(line: string): string | undefined {
  if (/no space left|not enough (?:space|disk)|disk (?:is )?full|winerror\s*112/iu.test(line)) {
    return "The runtime reported insufficient disk space while starting.";
  }
  if (/failed to (?:extract|load (?:python|embedded python))|could not load python/iu.test(line)) {
    return "The runtime reported a problem unpacking or loading its bundled Python runtime.";
  }
  if (/permission denied|access is denied|winerror\s*5\b/iu.test(line)) {
    return "The runtime reported a file or process permission failure.";
  }
  if (/address family not supported|failed to create.*(?:socket|listener)|failed to bind/iu.test(line)) {
    return "The runtime reported a local network listener failure.";
  }
  return undefined;
}

/** Google announces the link two ways, both on stderr: through $BROWSER (our helper re-emits it
 * JSON-encoded behind a private marker, preferred) and in plain text for terminal users. */
export function authorizationUrlFromLine(line: string): string | null {
  if (line.startsWith(ANTIGRAVITY_AUTH_PREFIX)) return line.slice(ANTIGRAVITY_AUTH_PREFIX.length).trim();
  if (!line.startsWith(BROWSER_MARKER)) return null;
  try {
    const url = JSON.parse(line.slice(BROWSER_MARKER.length));
    return typeof url === "string" ? url : null;
  } catch {
    return null;
  }
}

export function antigravityProfileDirectory(instanceId: string, baseDir = DATA_DIR): string {
  return join(baseDir, "providers", "antigravity", createHash("sha256").update(instanceId).digest("hex"));
}

/** A removed account's Google sign-in goes with its profile, so no refresh token outlives the account. Best effort:
 * the account is already gone from the config, and Windows refuses while a retiring process still holds a file. */
export async function removeAntigravityProfile(instanceId: string, baseDir = DATA_DIR): Promise<void> {
  forgetAntigravitySignIn(antigravityTokenPath(instanceId, baseDir));
  await rm(antigravityProfileDirectory(instanceId, baseDir), { recursive: true, force: true, maxRetries: 4, retryDelay: 250 })
    .catch((error) => {
      console.warn(`antigravity: could not remove a removed account's profile: ${error instanceof Error ? error.message : String(error)}`);
    });
}

export function antigravityTokenPath(instanceId: string, baseDir = DATA_DIR): string {
  return join(antigravityProfileDirectory(instanceId, baseDir), "antigravity-acp", "acp_token.json");
}

/** Signing out forgets only this account's stored Google sign-in; its profile stays for the next sign-in. */
export async function removeAntigravitySignIn(instanceId: string, baseDir = DATA_DIR): Promise<void> {
  const tokenPath = antigravityTokenPath(instanceId, baseDir);
  forgetAntigravitySignIn(tokenPath);
  await rm(tokenPath, { force: true, maxRetries: 4, retryDelay: 250 });
}

/** The runtime asked for a Google sign-in although a token file is stored (a revoked or ineligible account). */
export class AntigravitySignInRequired extends Error {
  constructor() {
    super("Antigravity asked for a new Google sign-in.");
  }
}

/** Token identities a runtime refused: they read signed out until a sign-in is accepted. A status read never clears one. */
const refusedTokens = new Map<string, Set<string>>();
/** Security: token identities written by a sign-in the browser session that started it never took. Accepting another
 * sign-in does not clear one: only a token of its own, or none, replaces it. */
const unacceptedTokens = new Map<string, Set<string>>();
const addStamp = (stamps: Map<string, Set<string>>, tokenPath: string, stamp: string) => stamps.set(tokenPath, (stamps.get(tokenPath) ?? new Set<string>()).add(stamp));
const refuseToken = (tokenPath: string, stamp: string) => addStamp(refusedTokens, tokenPath, stamp);
const usableTokenEntry = (info: Stats) => info.isFile() && info.size > 0 && info.size <= 1024 * 1024;
const tokenStamp = (info: Stats) => `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}`;

type TokenSnapshot = { stamp: string; usable: boolean };

/** The stored token as one open sees it: the identity comes from the descriptor its contents are read through, and a
 * token that changes while it is read is not usable. O_NONBLOCK keeps a planted FIFO from hanging it. Null when nothing
 * opens there. */
function tokenSnapshot(tokenPath: string): TokenSnapshot | null {
  let fd: number | null = null;
  try {
    fd = openSync(tokenPath, process.platform === "win32" ? "r" : constants.O_RDONLY | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    const stamp = tokenStamp(info);
    if (!usableTokenEntry(info)) return { stamp, usable: false };
    const contents = Buffer.alloc(info.size);
    let read = 0;
    while (read < contents.length) {
      const bytes = readSync(fd, contents, read, contents.length - read, read);
      if (bytes === 0) break;
      read += bytes;
    }
    return { stamp, usable: read === contents.length && tokenStamp(fstatSync(fd)) === stamp };
  } catch {
    return null;
  } finally {
    try { if (fd !== null) closeSync(fd); } catch {}
  }
}
const currentTokenStamp = (tokenPath: string): string | null => tokenSnapshot(tokenPath)?.stamp ?? null;
/** A sign-in under way, or finished and not taken yet, by token path, with the token identity stored before it began.
 * Until it is accepted only that token can count: what its runtime writes is an answer no browser session has taken. */
const signInsUnderWay = new Map<string, { key: object; before: string | null }>();
/** Accounts whose runtime answered `authenticate` with success and stored no token file here, in a sign-in its browser
 * session accepted (`agy acp` 1.5.19 ignores GEMINI_HOME and keeps its own login). Each belongs to the provider instance
 * that confirmed it and holds only on the runtime that signed in, since that runtime keeps the login. In memory only. */
const confirmedSignIns = new Map<string, { owner: object; runtime: string }>();
/** Moves on with every accepted sign-in, sign-out, removed profile and replaced instance: a refusal read by a lookup
 * that began before one of those belongs to the account as it was then. */
const signInGenerations = new Map<string, number>();
const nextSignInGeneration = (tokenPath: string) => signInGenerations.set(tokenPath, (signInGenerations.get(tokenPath) ?? 0) + 1);

/** Stands for the provider instance of an earlier run in a confirmation read back from disk, until an instance adopts it. */
const STORED_OWNER = {};
const loadedStates = new Set<string>();

/** Security: the refusals, the tokens set aside, the sign-in under way and the confirmation of each account survive a
 * restart. A sign-in that was under way when the process ended counts as interrupted: the token it wrote, which no
 * browser session took, is set aside. A state file that cannot be read sets the stored token aside too, since nothing
 * says it was accepted. A token stored before this state existed has no entry and stays usable. */
function loadSignInState(tokenPath: string): void {
  if (loadedStates.has(tokenPath)) return;
  loadedStates.add(tokenPath);
  const state = readSignInState(tokenPath);
  const interrupted = state === null ? { before: null } : state.pending;
  for (const stamp of state?.refused ?? []) refuseToken(tokenPath, stamp);
  for (const stamp of state?.unaccepted ?? []) addStamp(unacceptedTokens, tokenPath, stamp);
  if (state?.confirmed) confirmedSignIns.set(tokenPath, { owner: STORED_OWNER, runtime: state.confirmed.runtime });
  if (!interrupted) return;
  const stamp = currentTokenStamp(tokenPath);
  if (stamp !== null && stamp !== interrupted.before) addStamp(unacceptedTokens, tokenPath, stamp);
  persistSignInState(tokenPath);
}

function persistSignInState(tokenPath: string): boolean {
  const held = signInsUnderWay.get(tokenPath);
  const confirmed = confirmedSignIns.get(tokenPath);
  const saved = writeSignInState(tokenPath, {
    refused: [...(refusedTokens.get(tokenPath) ?? [])],
    unaccepted: [...(unacceptedTokens.get(tokenPath) ?? [])],
    pending: held ? { before: held.before } : null,
    confirmed: confirmed ? { runtime: confirmed.runtime } : null,
  });
  if (!saved) console.warn("antigravity: could not store the sign-in state of an account");
  return saved;
}

/** Forgets what this process holds about every account, as a restart does. The stored state stays. */
export function dropAntigravitySignInMemory(): void {
  for (const memory of [refusedTokens, unacceptedTokens, signInsUnderWay, confirmedSignIns, signInGenerations, signInRuntimes]) memory.clear();
  loadedStates.clear();
}

/** A runtime by the executable and harness the resolver chose, and the version it reported. */
export function antigravityRuntimeIdentity(runtime: Pick<AntigravityRuntime, "executablePath" | "harnessPath" | "version">): string {
  return JSON.stringify([runtime.executablePath, runtime.harnessPath, runtime.version]);
}

/** The account's sign-in as a lookup starting now sees it, so a refusal it reads later is held against that one only. */
export interface AntigravitySignInSeen {
  generation: number;
  stamp: string | null;
}

export function antigravitySignInSeen(tokenPath: string): AntigravitySignInSeen {
  loadSignInState(tokenPath);
  return { generation: signInGenerations.get(tokenPath) ?? 0, stamp: currentTokenStamp(tokenPath) };
}

/** `refusedBy`, the runtime that asked for a Google sign-in, refuses the stored token everywhere until a sign-in is
 * accepted, and ends a sign-in confirmed without a token only when it is the runtime that signed in. When which runtime
 * asked is not known, it ends that sign-in anyway and moves the account on as a sign-out does. Given what a lookup saw
 * when it began, a sign-in accepted since then stands, and a token written since is not the one refused. */
export function noteAntigravitySignInRequired(
  tokenPath: string,
  refusedBy: Pick<AntigravityRuntime, "executablePath" | "harnessPath" | "version"> | undefined,
  seen?: AntigravitySignInSeen,
): void {
  loadSignInState(tokenPath);
  if (seen && seen.generation !== (signInGenerations.get(tokenPath) ?? 0)) return;
  if (!refusedBy) {
    confirmedSignIns.delete(tokenPath);
    nextSignInGeneration(tokenPath);
  } else if (confirmedSignIns.get(tokenPath)?.runtime === antigravityRuntimeIdentity(refusedBy)) confirmedSignIns.delete(tokenPath);
  const stamp = currentTokenStamp(tokenPath);
  if (stamp !== null && (!seen || seen.stamp === stamp)) refuseToken(tokenPath, stamp);
  persistSignInState(tokenPath);
}

/** Security: sign-in runtimes that have not exited yet, by token path and the sign-in's key, from every provider instance
 * on that profile. `letGo` marks one no browser session can take any more: what it wrote is set aside once it exits. */
const signInRuntimes = new Map<string, Map<object, SignInRuntime>>();
type SignInRuntime = { letGo: boolean; stopped: Promise<void> };

const SIGN_IN_STOPPING = "An earlier Google sign-in for this account is still stopping. Try again in a moment.";
const SIGN_IN_UNAVAILABLE = "Google sign-in cannot start for this account right now. Try again in a moment.";
const UNACCEPTED_TOKEN = "This Antigravity account still stores a token from a Google sign-in nobody accepted. Sign out of Antigravity, then sign in again.";

function setAsideSignIn(tokenPath: string, key: object): void {
  loadSignInState(tokenPath);
  const held = signInsUnderWay.get(tokenPath);
  if (held?.key !== key) return;
  signInsUnderWay.delete(tokenPath);
  const stamp = currentTokenStamp(tokenPath);
  if (stamp !== null && stamp !== held.before) addStamp(unacceptedTokens, tokenPath, stamp);
  persistSignInState(tokenPath);
}

/** Settles once no sign-in runtime is left on the profile, from whichever provider instance started it, or after
 * `timeoutMs` while one still runs. */
export async function antigravitySignInsStopped(tokenPath: string, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), timeoutMs);
    timer.unref?.();
  });
  try {
    for (let running = signInRuntimes.get(tokenPath); running?.size; running = signInRuntimes.get(tokenPath)) {
      if ((await Promise.race([Promise.all([...running.values()].map((entry) => entry.stopped)), deadline])) === "late") return;
    }
  } finally {
    clearTimeout(timer);
  }
}

/** A sign-in named by `key` begins, with the token stored now as the one that may count until it is accepted. Security:
 * not while another sign-in or a sign-in runtime that has not exited holds the profile, nor over a token set aside from
 * a sign-in nobody took, which the new runtime would read. Nothing is removed: a stored token can be the account's own. */
export function holdAntigravitySignIn(tokenPath: string, key: object): void {
  loadSignInState(tokenPath);
  if (signInsUnderWay.has(tokenPath) || signInRuntimes.get(tokenPath)?.size) throw new PublicError(SIGN_IN_STOPPING, 409);
  const before = currentTokenStamp(tokenPath);
  if (before !== null && unacceptedTokens.get(tokenPath)?.has(before)) throw new PublicError(UNACCEPTED_TOKEN, 409);
  signInsUnderWay.set(tokenPath, { key, before });
  if (!persistSignInState(tokenPath)) {
    signInsUnderWay.delete(tokenPath);
    throw new PublicError(SIGN_IN_UNAVAILABLE, 503);
  }
}

/** The runtime of the sign-in named by `key`: the profile counts it as running until `exited` settles. */
export function watchAntigravitySignInRuntime(tokenPath: string, key: object, exited: Promise<void>): void {
  const running = signInRuntimes.get(tokenPath) ?? new Map<object, SignInRuntime>();
  signInRuntimes.set(tokenPath, running);
  const entry: SignInRuntime = {
    letGo: false,
    stopped: exited.then(() => {
      running.delete(key);
      if (!running.size && signInRuntimes.get(tokenPath) === running) signInRuntimes.delete(tokenPath);
      if (entry.letGo) setAsideSignIn(tokenPath, key);
    }),
  };
  running.set(key, entry);
}

/** The sign-in named by `key` can no longer be taken: once its runtime has exited, a token it wrote is set aside. */
export function releaseAntigravitySignIn(tokenPath: string, key: object): void {
  const running = signInRuntimes.get(tokenPath)?.get(key);
  if (running) running.letGo = true;
  else setAsideSignIn(tokenPath, key);
}

/** The browser session that started a sign-in accepted the runtime's success. Without a usable token file it counts for
 * `owner`, the provider instance that ran it, on `runtime`, the one that signed in; a sign-in that stored one is read
 * from that token, as before, and ends `owner`'s earlier confirmation so a later removed token reads as signed out.
 * Security: one that left in place a token written by a sign-in nobody took confirms nothing, so the account reads
 * signed out until a sign-in stores its own; given `key`, neither does a sign-in that is not the one holding the profile. */
export function confirmAntigravitySignIn(tokenPath: string, owner: object, runtime: AntigravityRuntime, key?: object): void {
  loadSignInState(tokenPath);
  if (key !== undefined && signInsUnderWay.get(tokenPath)?.key !== key) return;
  refusedTokens.delete(tokenPath);
  signInsUnderWay.delete(tokenPath);
  nextSignInGeneration(tokenPath);
  const token = tokenSnapshot(tokenPath);
  const setAside = token !== null && unacceptedTokens.get(tokenPath)?.has(token.stamp) === true;
  if (!setAside) unacceptedTokens.delete(tokenPath);
  if (setAside || token?.usable) {
    if (confirmedSignIns.get(tokenPath)?.owner === owner) confirmedSignIns.delete(tokenPath);
  } else confirmedSignIns.set(tokenPath, { owner, runtime: antigravityRuntimeIdentity(runtime) });
  persistSignInState(tokenPath);
}

/** Drops the confirmation, only `owner`'s when given: a provider instance that replaced it may hold its own by now. */
export function forgetAntigravitySignIn(tokenPath: string, owner?: object): void {
  loadSignInState(tokenPath);
  const confirmed = confirmedSignIns.get(tokenPath);
  if (owner !== undefined) {
    // The instance goes away, as at a restart: the confirmation stays for the next instance of this account.
    if (confirmed?.owner === owner) confirmed.owner = STORED_OWNER;
    return;
  }
  confirmedSignIns.delete(tokenPath);
  nextSignInGeneration(tokenPath);
  persistSignInState(tokenPath);
}

/** A provider instance starts for the account. A confirmation stored by an earlier run, or by an instance that went
 * away, is its own; one held by an instance that is still running is not carried over. */
export function adoptAntigravitySignIn(tokenPath: string, owner: object): void {
  loadSignInState(tokenPath);
  const confirmed = confirmedSignIns.get(tokenPath);
  if (confirmed?.owner === STORED_OWNER) confirmed.owner = owner;
  else if (confirmed) forgetAntigravitySignIn(tokenPath);
}

const SIGN_IN_WORDS = /\bauthenticat|\bunauthenticated\b|\bsign(?:ed)?[ -]?in\b|\blog(?:ged)?[ -]?in\b|\bcredentials?\b/iu;

/** -32000 is ACP's `auth_required`, but an agent may reuse it for other failures; the text must agree. */
export function antigravitySignInError(error: unknown): boolean {
  const value = error as { code?: unknown; message?: unknown; data?: unknown } | null;
  if (value?.code !== -32000) return false;
  const data = typeof value.data === "string" ? value.data : value.data && typeof value.data === "object" ? JSON.stringify(value.data) : "";
  return SIGN_IN_WORDS.test(`${typeof value.message === "string" ? value.message : ""} ${data.slice(0, 2_000)}`);
}

/** An isolated Google profile per instance; foreign Google credentials are stripped so the account
 * and billing never change silently. */
export async function prepareAntigravityProfile(input: {
  instanceId: string;
  runtime: AntigravityRuntime;
  baseEnv?: NodeJS.ProcessEnv;
  baseDir?: string;
  profileDirectory?: string;
  tempDirectory?: string;
  platform?: NodeJS.Platform;
}): Promise<AntigravityProfile> {
  const directory = resolve(input.profileDirectory ?? antigravityProfileDirectory(input.instanceId, input.baseDir));
  const acpDirectory = join(directory, "antigravity-acp");
  await mkdir(acpDirectory, { recursive: true, mode: 0o700 });
  const skillsDirectory = join(directory, "seira-skills");
  await mkdir(skillsDirectory, { recursive: true, mode: 0o700 });
  if (!(await lstat(skillsDirectory)).isDirectory()) throw new Error("Antigravity staging path must be a real directory.");
  if (process.platform !== "win32") {
    const { chmod } = await import("node:fs/promises");
    await chmod(directory, 0o700);
    await chmod(acpDirectory, 0o700);
  }
  writeFileAtomic(
    join(acpDirectory, "settings.json"),
    `${JSON.stringify({ auth: { type: "oauth-personal" } })}\n`,
    { mode: 0o600 },
  );

  const executable = process.platform === "win32" ? ownNode().replaceAll("\\", "/") : ownNode();
  if (/\r|\n|\0|%s/u.test(executable) || executable.includes(delimiter)) {
    throw new Error("The Seira runtime path cannot safely suppress Antigravity browser launches.");
  }
  const browserCommand = [executable, "-e", browserHelperSource, "--", "%s"]
    .map(quoteBrowserArgument)
    .join(" ");
  const environment: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(input.baseEnv ?? process.env)) {
    if (!REMOVED_ENVIRONMENT_KEYS.has(key.toUpperCase())) environment[key] = value;
  }
  stripWorkspaceCredentialEnv(environment);
  const caBundle = (input.platform ?? process.platform) === "linux" ? linuxCaBundle(input.baseEnv ?? process.env) : undefined;
  Object.assign(environment, {
    ...(caBundle ? { SSL_CERT_FILE: caBundle } : {}),
    GEMINI_HOME: directory,
    AGY_ACP_FORCE_FILE_STORAGE: "1",
    ANTIGRAVITY_HARNESS_PATH: input.runtime.harnessPath,
    BROWSER: browserCommand,
    PYTHONUNBUFFERED: "1",
    ELECTRON_RUN_AS_NODE: "1",
  });
  // On Windows the runtime unpacks 0.34-1.26 GB into TEMP per launch: one Seira folder per instance,
  // stable so the pooled spawn contract (which hashes this env) holds.
  let tempDirectory: string | undefined;
  if ((input.platform ?? process.platform) === "win32") {
    tempDirectory = resolve(input.tempDirectory ?? antigravityTempDir(input.baseDir ?? DATA_DIR, input.instanceId));
    await mkdir(tempDirectory, { recursive: true });
    setAntigravityTempEnvironment(environment, tempDirectory, "win32");
  }
  return {
    directory,
    tokenPath: join(acpDirectory, "acp_token.json"),
    environment,
    ...(tempDirectory ? { tempDirectory } : {}),
  };
}

/** `runtime` is the one the account would run on now: a sign-in confirmed without a token counts on that runtime only,
 * and on any other the token file decides, as before. */
export async function antigravityProfileAuthenticated(profile: AntigravityProfile, runtime?: AntigravityRuntime): Promise<boolean> {
  // Security: nothing here awaits, so the token, its refusals and the sign-ins under way are read as one state.
  const { tokenPath } = profile;
  loadSignInState(tokenPath);
  const confirmed = confirmedSignIns.get(tokenPath);
  if (confirmed && runtime && confirmed.runtime === antigravityRuntimeIdentity(runtime)) return true;
  const token = tokenSnapshot(tokenPath);
  if (!token?.usable || refusedTokens.get(tokenPath)?.has(token.stamp) || unacceptedTokens.get(tokenPath)?.has(token.stamp)) return false;
  const held = signInsUnderWay.get(tokenPath);
  return !held || held.before === token.stamp;
}

interface PendingRpc {
  resolve(value: any): void;
  reject(error: Error): void;
  timer?: ReturnType<typeof setTimeout>;
}

export class AntigravityAcpClient {
  readonly child: ChildProcess;
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();
  private buffer = "";
  private diagnosticBuffer = "";
  private initializationComplete = false;
  private startupOutputBytes = 0;
  private startupDiagnosticBytes = 0;
  private nativeStartupHint?: string;
  /** What it printed since it last answered, masked (sign-in links are taken out before), for the exit message. */
  private readonly stderrTail = new StderrTail();
  private closed = false;
  private stopping?: Promise<boolean>;
  private readonly onAuthorizationUrl?: (url: string) => void;
  private readonly tempDirectory?: string;
  private readonly runtimeVersion: string | null;
  /** On Windows a running executable pins its file and directory: do not rename or delete before this settles. */
  readonly exited: Promise<void>;

  constructor(
    runtime: AntigravityRuntime,
    profile: AntigravityProfile,
    cwd: string,
    onAuthorizationUrl?: (url: string) => void,
    relay?: BoxRelay,
  ) {
    this.onAuthorizationUrl = onAuthorizationUrl;
    this.tempDirectory = profile.tempDirectory;
    this.runtimeVersion = runtime.version;
    this.child = spawnCli(
      runtime.executablePath,
      process.platform === "linux" ? ["--uid="] : [],
      { cwd, env: profile.environment, stdio: ["pipe", "pipe", "pipe"], box: { ro: [join(profile.directory, "seira-skills")], ...(relay ? { relay: relay.socketPath } : {}) } },
      "bot",
    );
    this.child.stdout!.setEncoding("utf8");
    this.child.stdout!.on("data", (chunk: string) => this.consume(chunk));
    // Never surface raw stderr: it can contain authorization codes. Only masked last lines reach the exit message.
    this.child.stderr!.setEncoding("utf8");
    this.child.stderr!.on("data", (chunk: string) => this.consumeDiagnostics(chunk));
    this.child.once("error", (error) => this.failAll(error));
    this.exited = new Promise((resolve) => {
      this.child.once("close", (code, signal) => {
        if (authorizationUrlFromLine(this.diagnosticBuffer) === null) this.noteDiagnostic(this.diagnosticBuffer);
        this.diagnosticBuffer = "";
        if (!this.closed) this.failAll(new Error(
          `Antigravity ACP${this.runtimeVersion ? ` ${this.runtimeVersion}` : ""} exited ${code ?? signal ?? "unexpectedly"}${exitDetail(code, signal, this.stderrTail.text)}.${this.nativeStartupHint ? ` ${this.nativeStartupHint}` : ""}`,
        ));
        resolve();
      });
      // Failed spawns also emit `close`; an `error` alone can mean a failed kill.
    });
  }

  private consume(chunk: string) {
    if (this.closed) return;
    if (!this.initializationComplete) this.startupOutputBytes += Buffer.byteLength(chunk);
    this.buffer += chunk;
    if (Buffer.byteLength(this.buffer) > MAX_PROTOCOL_LINE_BYTES) {
      this.failAll(new Error("Antigravity sent a protocol line that is too large."));
      this.close();
      return;
    }
    const { lines, rest } = takeLines(this.buffer);
    this.buffer = rest;
    for (const line of lines) {
      if (this.announceAuthorizationUrl(line)) continue;
      let message: any;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof message?.id !== "number") continue;
      const pending = this.pending.get(message.id);
      if (!pending) continue;
      this.pending.delete(message.id);
      if (pending.timer) clearTimeout(pending.timer);
      if (message.error) {
        const error = new Error(message.error.message ?? "Antigravity ACP request failed.");
        Object.assign(error, { code: message.error.code, data: message.error.data });
        pending.reject(error);
      } else pending.resolve(message.result);
    }
  }

  private announceAuthorizationUrl(line: string): boolean {
    const raw = authorizationUrlFromLine(line);
    if (raw === null) return false;
    try {
      const { authorizationUrl } = parseAntigravityAuthorizationUrl(raw);
      if (!this.onAuthorizationUrl) throw new AntigravitySignInRequired();
      this.onAuthorizationUrl(authorizationUrl);
    } catch (error) {
      this.failAll(error instanceof Error ? error : new Error(String(error)));
    }
    return true;
  }

  /** Lines are matched and released at once and the tail is capped, so no authorization code is held. */
  private consumeDiagnostics(chunk: string) {
    if (!this.initializationComplete) this.startupDiagnosticBytes += Buffer.byteLength(chunk);
    const { lines, rest } = takeLines(this.diagnosticBuffer + chunk);
    this.diagnosticBuffer = rest.length > MAX_DIAGNOSTIC_LINE_CHARS ? "" : rest;
    for (const line of lines) {
      if (!this.announceAuthorizationUrl(line)) this.noteDiagnostic(line);
    }
  }

  private noteDiagnostic(line: string) {
    this.noteStartupDiagnostic(line);
    this.stderrTail.note(line);
  }

  private noteStartupDiagnostic(line: string) {
    if (!this.initializationComplete) this.nativeStartupHint ??= startupHint(line);
  }

  private failAll(error: Error) {
    for (const pending of this.pending.values()) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  /** When `timeoutMs` passes, `expired` decides: a number waits that many milliseconds more, an Error fails the request. */
  request(
    method: string,
    params: unknown,
    timeoutMs = 30_000,
    expired: () => Promise<number | Error> = async () => new Error(`${method} timed out.`),
  ): Promise<any> {
    if (this.closed) return Promise.reject(new Error("Antigravity ACP is closed."));
    const id = this.nextId++;
    return new Promise((resolveRequest, reject) => {
      const arm = (milliseconds: number) => {
        const timer = setTimeout(async () => {
          const outcome = await expired();
          const pending = this.pending.get(id);
          if (!pending) return;
          if (typeof outcome === "number") {
            pending.timer = arm(outcome);
            return;
          }
          this.pending.delete(id);
          reject(outcome);
        }, milliseconds);
        timer.unref?.();
        return timer;
      };
      this.pending.set(id, { resolve: resolveRequest, reject, timer: arm(timeoutMs) });
      this.child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  /** `complete` is false when the count ran out of time: `bytes` is then only a lower bound. */
  private async unpackedBytes(): Promise<{ bytes: number; complete: boolean }> {
    if (!this.tempDirectory) return { bytes: 0, complete: true };
    return folderBytes(this.tempDirectory, Date.now() + UNPACK_COUNT_BUDGET_MS);
  }

  async initialize(windowMs = STARTUP_TIMEOUT_MS, deadline = Date.now() + STARTUP_CAP_MS): Promise<any> {
    const started = Date.now();
    const counting = this.unpackedBytes();
    let unpacked: number | undefined;
    const expired = async (): Promise<number | Error> => {
      const before = (await counting).bytes;
      const count = await this.unpackedBytes();
      const now = count.bytes;
      const progressing = !count.complete || now > (unpacked ?? before);
      if (count.complete) unpacked = now;
      const left = deadline - Date.now();
      if (progressing && left > 0) return Math.min(windowMs, left);
      this.noteStartupDiagnostic(this.diagnosticBuffer);
      return new Error(
        `Antigravity initialization timed out after ${Math.ceil((Date.now() - started) / 1_000)} seconds (${process.platform}-${process.arch}). ` +
        "The executable was found, but did not finish starting. " +
        (this.nativeStartupHint ? `${this.nativeStartupHint} ` : "") +
        `Startup output: ${this.startupOutputBytes} bytes; diagnostic output: ${this.startupDiagnosticBytes} bytes. ` +
        (this.tempDirectory ? `Unpacked into temp: ${Math.round(Math.max(0, now - before) / 1_000_000)} MB. ` : "") +
        "Retry setup. If it still fails, share this error and your Seira version; do not paste Google sign-in links or tokens.",
      );
    };
    const initialized = await this.request("initialize", {
      protocolVersion: 1,
      clientInfo: antigravityClientInfo(this.runtimeVersion),
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    }, Math.min(windowMs, Math.max(0, deadline - Date.now())), expired);
    this.initializationComplete = true;
    this.nativeStartupHint = undefined;
    this.stderrTail.clear();
    return initialized;
  }

  /** End input so the runtime exits by itself and removes what it unpacked; force-stop after
   * GRACEFUL_EXIT_MS. On Windows killCliTree does nothing once the runtime exited. */
  close() {
    if (this.closed) return;
    this.closed = true;
    this.failAll(new Error("Antigravity ACP was closed."));
    this.stopping = this.stopGracefully();
  }

  private async stopGracefully(): Promise<boolean> {
    try {
      this.child.stdin?.end();
    } catch {}
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.exited,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, GRACEFUL_EXIT_MS);
        timer.unref?.();
      }),
    ]);
    clearTimeout(timer);
    return killCliTree(this.child);
  }

  async closeAndWait(timeoutMs = 12_000): Promise<boolean> {
    this.close();
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
      timer.unref?.();
    });
    try {
      return await Promise.race([this.stopping!, timedOut]);
    } finally {
      clearTimeout(timer);
    }
  }
}

export function parseAntigravityAuthorizationUrl(authorizationUrl: string): {
  authorizationUrl: string;
  redirectUri: string;
  state: string;
} {
  if (authorizationUrl.length > 16_384 || /\s/u.test(authorizationUrl)) {
    throw new Error("Antigravity returned an invalid Google sign-in URL.");
  }
  const url = new URL(authorizationUrl);
  const state = url.searchParams.get("state");
  const redirectUri = url.searchParams.get("redirect_uri");
  if (
    url.origin !== "https://accounts.google.com" ||
    url.pathname !== "/o/oauth2/v2/auth" ||
    url.username || url.password || url.hash ||
    url.searchParams.getAll("state").length !== 1 ||
    url.searchParams.getAll("redirect_uri").length !== 1 ||
    url.searchParams.getAll("response_type").length !== 1 ||
    url.searchParams.get("response_type") !== "code" ||
    !state || state.length > 512 || /\s/u.test(state) ||
    !redirectUri || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/$/u.test(redirectUri)
  ) throw new Error("Antigravity returned an invalid Google sign-in URL.");
  const redirect = new URL(redirectUri);
  if (Number(redirect.port) < 1024 || Number(redirect.port) > 65535) {
    throw new Error("Antigravity returned an invalid Google sign-in URL.");
  }
  return { authorizationUrl, redirectUri, state };
}

export function validateAntigravityCallbackUrl(
  pending: { redirectUri: string; state: string },
  callbackUrl: string,
): URL {
  if (callbackUrl.length > 16_384) throw new Error("The sign-in response URL is too long.");
  let callback: URL;
  try { callback = new URL(callbackUrl); }
  catch { throw new Error("Paste the complete redirect URL from Google."); }
  const expected = new URL(pending.redirectUri);
  const states = callback.searchParams.getAll("state");
  const codes = callback.searchParams.getAll("code");
  const errors = callback.searchParams.getAll("error");
  const issuers = callback.searchParams.getAll("iss");
  if (
    callback.protocol !== "http:" || callback.hostname !== "127.0.0.1" ||
    callback.origin !== expected.origin || callback.pathname !== expected.pathname ||
    callback.username || callback.password || callback.hash ||
    states.length !== 1 || states[0] !== pending.state ||
    !((codes.length === 1 && codes[0] && errors.length === 0) ||
      (errors.length === 1 && errors[0] && codes.length === 0)) ||
    issuers.length > 1 || (issuers.length === 1 && issuers[0] !== "https://accounts.google.com")
  ) throw new Error("This redirect URL does not belong to the current sign-in.");
  return callback;
}

/** Delivers the callback to the runtime's listener on 127.0.0.1, which is the box's own loopback when the runtime runs in
 * a bot box with its own network: `relay` reaches it there. */
export async function forwardAntigravityCallback(callback: URL, relay?: Pick<BoxRelay, "connect">): Promise<void> {
  const socket = relay ? await relay.connect(Number(callback.port)) : null;
  return new Promise((resolveForward, reject) => {
    const req = httpRequest({
      protocol: "http:",
      hostname: "127.0.0.1",
      port: callback.port,
      path: `${callback.pathname}${callback.search}`,
      method: "GET",
      ...(socket ? { createConnection: () => socket } : { agent: false }),
      timeout: 10_000,
    }, (response) => {
      response.resume();
      response.once("end", () => {
        const status = response.statusCode ?? 0;
        if (status >= 200 && status < 300) resolveForward();
        else reject(new Error("Could not deliver the Google sign-in response."));
      });
      response.once("error", reject);
    });
    req.once("timeout", () => req.destroy(new Error("The Google sign-in response timed out.")));
    req.once("error", reject);
    req.end();
  });
}

function modelOptions(value: unknown): ModelCatalog["options"] {
  if (!Array.isArray(value)) return [];
  const result: ModelCatalog["options"] = [];
  const seen = new Set<string>();
  const visit = (entry: any) => {
    if (Array.isArray(entry?.options)) return entry.options.forEach(visit);
    const id = typeof entry?.value === "string" ? entry.value : "";
    if (!id || seen.has(id)) return;
    seen.add(id);
    result.push({ id, label: typeof entry?.name === "string" && entry.name.trim() ? entry.name.trim() : id });
  };
  value.forEach(visit);
  return result;
}

export function catalogFromAntigravityConfigOptions(
  configOptions: unknown,
  fallbackDefault: string,
): ModelCatalog | null {
  const model = Array.isArray(configOptions)
    ? configOptions.find((option: any) => option?.id === "model" && option?.type === "select")
    : null;
  const options = modelOptions(model?.options);
  if (!options.length) return null;
  const current = typeof model?.currentValue === "string" ? model.currentValue : "";
  const defaultModel = options.some((option) => option.id === fallbackDefault) ? fallbackDefault : current || options[0]!.id;
  const selectedModel = current || defaultModel;
  const variants = acpVariantOption({ configOptions })?.options;
  return {
    default: defaultModel,
    options: options.map((option) => option.id === selectedModel && variants?.length ? { ...option, variants } : option),
  };
}

export function antigravityOfferedModes(configOptions: unknown): string[] {
  const mode = Array.isArray(configOptions) ? configOptions.find((option: any) => option?.id === "mode") : null;
  return modelOptions(mode?.options).map((option) => option.id);
}

export async function probeAntigravityModels(input: {
  runtime: AntigravityRuntime;
  profile: AntigravityProfile;
  cwd?: string;
  fallbackDefault: string;
  timeoutMs?: number;
}): Promise<ModelCatalog> {
  const deadline = Date.now() + (input.timeoutMs ?? STARTUP_CAP_MS);
  const remaining = () => {
    const milliseconds = deadline - Date.now();
    if (milliseconds <= 0) throw new Error("Antigravity model discovery timed out.");
    return Math.min(milliseconds, STARTUP_TIMEOUT_MS);
  };
  // Taken before the first request: a sign-in accepted while this lookup runs is not undone by what it reads.
  const seen = antigravitySignInSeen(input.profile.tokenPath);
  const client = new AntigravityAcpClient(input.runtime, input.profile, input.cwd ?? input.profile.directory);
  try {
    const initialized = await client.initialize(remaining(), deadline);
    await client.request("authenticate", { methodId: "oauth-personal" }, remaining());
    const session = await client.request(
      "session/new",
      { cwd: input.cwd ?? input.profile.directory, mcpServers: [], ...antigravitySessionSetup(initialized) },
      remaining(),
    );
    const catalog = catalogFromAntigravityConfigOptions(session?.configOptions, input.fallbackDefault);
    if (!catalog) throw new Error("Antigravity did not return a model catalog for this Google account.");
    const budget = Math.min(VARIANT_SURVEY_MS, deadline - Date.now());
    if (budget <= 0) return catalog;
    // The survey reads a refused request as a model it could not switch to: a refused sign-in has to be noted first.
    const surveyed = await surveyModelVariants((method, params) => client.request(method, params, budget).catch((error: unknown) => {
      noteIfSignInRefused(error, input.runtime, input.profile.tokenPath, seen);
      throw error;
    }), session, budget);
    return {
      ...catalog,
      options: catalog.options.map((option) => {
        const variants = surveyed.get(option.id);
        return !option.variants?.length && variants?.length ? { ...option, variants } : option;
      }),
    };
  } catch (error) {
    noteIfSignInRefused(error, input.runtime, input.profile.tokenPath, seen);
    throw error;
  } finally {
    client.close();
  }
}

/** A refused sign-in comes as ACP's `auth_required` or as a sign-in URL the runtime announced during a request. */
function noteIfSignInRefused(error: unknown, runtime: AntigravityRuntime, tokenPath: string, seen: AntigravitySignInSeen): void {
  if (error instanceof AntigravitySignInRequired || antigravitySignInError(error)) noteAntigravitySignInRequired(tokenPath, runtime, seen);
}

/** Whether runtimes that offer some models only to editors they know are told an editor's name. */
export const ANTIGRAVITY_EDITOR_CLIENT_NAME = true;
// `agy acp` 1.5.1 offers every model to every ACP client; older runtimes allowlist editors.
const OPEN_MODEL_ACCESS_RELEASE = [1, 5, 1] as const;

/** The `clientInfo` a runtime of `version` is started with. Before 1.5.1, and for a version that is not known, a runtime
 * offers its non-Gemini models only to clients on its allowlist, so it is given a name from that list. */
export function antigravityClientInfo(version: string | null | undefined, editorName = ANTIGRAVITY_EDITOR_CLIENT_NAME): { name: string; version: string } {
  const match = /^(\d+)\.(\d+)\.(\d+)/u.exec(version?.trim() ?? "");
  const open = match !== null && OPEN_MODEL_ACCESS_RELEASE.reduce((difference, part, index) => difference || Number(match[index + 1]) - part, 0) >= 0;
  return open || !editorName ? { name: "seira", version: "0.0.0" } : { name: "zed", version: "0.0.0" };
}

const runtimeVersion = (value: unknown) => typeof value === "string" ? value.replace(/^agy_acp_server_/u, "").trim() : "";

/** agy_acp_server 1.4.2 to 1.4.5 create or overwrite skills/system/run-workflow/SKILL.md in the session's folder unless
 * the session turns its `run_workflow` tool off. Sent with session/new, session/load and session/resume. */
export function antigravitySessionSetup(initialized: any): { _meta?: { antigravity: { disabledTools: string[] } } } {
  const match = /^1\.4\.(\d+)(?!\d)/u.exec(runtimeVersion(initialized?.agentInfo?.version));
  const patch = match ? Number(match[1]) : -1;
  return patch >= 2 && patch <= 5 ? { _meta: { antigravity: { disabledTools: ["run_workflow"] } } } : {};
}

export function isValidAntigravityInitializeResult(
  initialized: any,
  expectedVersion: string,
): boolean {
  if (!initialized || initialized.protocolVersion !== 1) return false;
  const name = initialized.agentInfo?.name;
  if (name !== "antigravity-acp" && name !== "Google Antigravity") return false;
  const actualVersion = initialized.agentInfo?.version;
  if (typeof actualVersion !== "string") return false;
  const normalizedActual = runtimeVersion(actualVersion);
  const normalizedExpected = runtimeVersion(expectedVersion);
  if (actualVersion !== expectedVersion && normalizedActual !== normalizedExpected) return false;
  // ACP advertises optional operations as capability objects (even empty); older runtimes send booleans.
  const advertised = (value: unknown) => value === true
    || (typeof value === "object" && value !== null && !Array.isArray(value));
  if (
    initialized.agentCapabilities?.loadSession !== true ||
    !advertised(initialized.agentCapabilities?.sessionCapabilities?.resume) ||
    !advertised(initialized.agentCapabilities?.auth?.logout)
  ) {
    return false;
  }
  if (!Array.isArray(initialized.authMethods) || !initialized.authMethods.some((method: any) => method?.id === "oauth-personal")) {
    return false;
  }
  return true;
}

export async function validateAntigravityRuntime(runtime: AntigravityRuntime, expectedVersion: string): Promise<void> {
  const profileDirectory = await mkdtemp(join(tmpdir(), "seira-antigravity-verify-"));
  let client: AntigravityAcpClient | undefined;
  let tempDirectory: string | undefined;
  let failed = false;
  let failure: unknown;
  try {
    const profile = await prepareAntigravityProfile({
      instanceId: `verify-${randomUUID()}`,
      runtime,
      profileDirectory,
      tempDirectory: antigravityTempDir(DATA_DIR, VERIFICATION_TEMP_KEY),
    });
    tempDirectory = profile.tempDirectory;
    client = new AntigravityAcpClient(runtime, profile, profileDirectory);
    const initialized = await client.initialize();
    if (!isValidAntigravityInitializeResult(initialized, expectedVersion)) {
      throw new Error("The download did not identify as the expected Google Antigravity ACP release.");
    }
  } catch (error) {
    failed = true;
    failure = error;
  }
  // The caller is about to rename this executable's directory: touch nothing before a confirmed close.
  let stopped = !client;
  try {
    if (client) {
      stopped = await client.closeAndWait();
      if (!stopped) throw new Error("Antigravity did not shut down after runtime verification.");
    }
  } catch (error) {
    if (!failed) {
      failed = true;
      failure = error;
    }
  }
  if (stopped) {
    await rm(profileDirectory, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 })
      .catch((error) => {
        console.warn(`antigravity: could not remove verification files ${profileDirectory}: ${error instanceof Error ? error.message : String(error)}`);
      });
    if (tempDirectory) {
      await sweepAntigravityTemp(VERIFICATION_TEMP_KEY).catch((error) => {
        console.warn(`antigravity: could not clear verification files: ${error instanceof Error ? error.message : String(error)}`);
      });
    }
  }
  if (failed) throw failure;
}
