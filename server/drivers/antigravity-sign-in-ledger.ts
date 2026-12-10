import { randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, openSync, readSync, type Stats } from "node:fs";
import { dirname } from "node:path";

import { PublicError } from "../public-error.ts";
import type { AntigravityRuntime } from "./antigravity-runtime.ts";
import { clearSignInScratch, readSignInState, removeStoredToken, revokeSignInState, writeSignInState } from "./antigravity-sign-in-state.ts";

/** Token identities a runtime refused: they read signed out until a sign-in is accepted. A status read never clears one. */
const refusedTokens = new Map<string, Set<string>>();
/** Security: token identities written by a sign-in the browser session that started it never took. Accepting another
 * sign-in does not clear one: only a token of its own, or none, replaces it. */
const unacceptedTokens = new Map<string, Set<string>>();
const addStamp = (stamps: Map<string, Set<string>>, tokenPath: string, stamp: string) => stamps.set(tokenPath, (stamps.get(tokenPath) ?? new Set<string>()).add(stamp));
/** Security: the stamp of the one stored token a sign-in accepted, by token path. Once an account has stored state, no
 * other token is usable after a restart, whatever the token file looks like. */
const acceptedTokens = new Map<string, string | null>();
/** Accounts with stored state, or with state this process tried to store. An account without it predates the state. */
const accountsWithState = new Set<string>();
/** Accounts whose last refusal or sign-out did not finish on disk, or whose stored state could not be trusted. A token
 * a runtime rewrites is never accepted for one of them; only an accepted sign-in clears it. */
const uncertainAccounts = new Set<string>();
/** Accounts whose state could not be renewed at start: nothing is available for them until one durable write works. */
const leaseFailed = new Set<string>();
/** A refusal or sign-out whose durable steps did not all finish, by token path. The account stays unavailable and the
 * steps are retried when it is used, on a timer and at shutdown. `stamp` is the token to remove: "any" for a sign-out. */
type PendingTransition = { stamp: string | "any"; token: boolean; revoke: boolean };
const pendingTransitions = new Map<string, PendingTransition>();
const RETRY_MS = 60_000;
/** Names this run in every state it writes. A state whose run never wrote `clean: true` was cut short: a crash, a kill, a
 * refused final write or a transition still pending. */
let runEpoch = randomUUID();
let retryTimer: ReturnType<typeof setInterval> | undefined;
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

/** Security: the accepted token, the refusals, the tokens set aside, the sign-in under way and the confirmation of each
 * account survive a restart. After a restart a stored token is usable only when the stored state names it as accepted,
 * or when the account has no stored state at all (it predates the state, and its token becomes the accepted one). A
 * sign-in that was under way when the process ended counts as interrupted: the token it wrote, which no browser session
 * took, is set aside. A state file that cannot be read, or that a commit that did not finish left a scratch file for,
 * makes every stored token unusable until a new sign-in is accepted. */
function loadSignInState(tokenPath: string): void {
  if (loadedStates.has(tokenPath)) return;
  loadedStates.add(tokenPath);
  const stored = readSignInState(tokenPath);
  if (stored.kind === "absent") {
    const token = tokenSnapshot(tokenPath);
    if (!token?.usable) return;
    hookRunEnd();
    acceptedTokens.set(tokenPath, token.stamp);
    renewLease(tokenPath);
    return;
  }
  accountsWithState.add(tokenPath);
  const state = stored.kind === "stored" ? stored.state : null;
  if (!state) uncertainAccounts.add(tokenPath);
  hookRunEnd();
  // Security: what an earlier run accepted is uncertain when that run did not end cleanly: it may have had a refusal or
  // a sign-out it could not store. Nothing accepted before this start is available until a new sign-in commits.
  const cutShort = state?.run != null && !state.run.clean;
  if (cutShort) uncertainAccounts.add(tokenPath);
  const interrupted = state === null ? { before: null } : state.pending;
  acceptedTokens.set(tokenPath, cutShort ? null : state?.accepted ?? null);
  for (const stamp of state?.refused ?? []) refuseToken(tokenPath, stamp);
  for (const stamp of state?.unaccepted ?? []) addStamp(unacceptedTokens, tokenPath, stamp);
  if (state?.confirmed && !cutShort) confirmedSignIns.set(tokenPath, { owner: STORED_OWNER, runtime: state.confirmed.runtime });
  if (interrupted) {
    const stamp = currentTokenStamp(tokenPath);
    if (stamp !== null && stamp !== interrupted.before) addStamp(unacceptedTokens, tokenPath, stamp);
  }
  renewLease(tokenPath);
}

/** Security: at start nothing the stored state grants is available until one durable write of the state works. When it
 * does not, the account stays unavailable for this run; the next sign-in attempt tries again. */
function renewLease(tokenPath: string): void {
  if (!persistSignInState(tokenPath)) leaseFailed.add(tokenPath);
}

function persistSignInState(tokenPath: string, clean = false): boolean {
  const held = signInsUnderWay.get(tokenPath);
  const confirmed = confirmedSignIns.get(tokenPath);
  accountsWithState.add(tokenPath);
  const saved = writeSignInState(tokenPath, {
    accepted: acceptedTokens.get(tokenPath) ?? null,
    refused: [...(refusedTokens.get(tokenPath) ?? [])],
    unaccepted: [...(unacceptedTokens.get(tokenPath) ?? [])],
    pending: held ? { before: held.before } : null,
    confirmed: confirmed ? { runtime: confirmed.runtime } : null,
    run: { epoch: runEpoch, clean },
  });
  if (saved) leaseFailed.delete(tokenPath);
  else console.warn("antigravity: could not store the sign-in state of an account");
  return saved;
}

/** Forgets what this process holds about every account, as a restart does. The stored state stays. */
export function dropAntigravitySignInMemory(): void {
  for (const memory of [refusedTokens, unacceptedTokens, acceptedTokens, tokenWatchers, signInsUnderWay, confirmedSignIns, signInGenerations, signInRuntimes]) memory.clear();
  loadedStates.clear();
  accountsWithState.clear();
  uncertainAccounts.clear();
  leaseFailed.clear();
  pendingTransitions.clear();
  runEpoch = randomUUID();
  if (retryTimer) clearInterval(retryTimer);
  retryTimer = undefined;
}

/** Runtime processes of an account that started on its accepted token, by token path: each holds that token's stamp. */
const tokenWatchers = new Map<string, Set<{ stamp: string }>>();

/** An account runtime process starts. A token it rewrites while running (a refresh) stays the accepted one, once its
 * runtime has stored it, and only while the account has no sign-in under way and nothing refused or set aside it. */
export function watchAntigravityAccountRuntime(tokenPath: string, exited: Promise<void>): void {
  loadSignInState(tokenPath);
  if (accountHeld(tokenPath)) return;
  const stamp = acceptedTokens.get(tokenPath) ?? null;
  if (stamp === null || currentTokenStamp(tokenPath) !== stamp) return;
  const watcher = { stamp };
  const watchers = tokenWatchers.get(tokenPath) ?? new Set<{ stamp: string }>();
  watchers.add(watcher);
  tokenWatchers.set(tokenPath, watchers);
  void exited.then(() => {
    acceptRefreshedToken(tokenPath);
    watchers.delete(watcher);
    if (!watchers.size && tokenWatchers.get(tokenPath) === watchers) tokenWatchers.delete(tokenPath);
  });
}

function acceptRefreshedToken(tokenPath: string): void {
  const accepted = acceptedTokens.get(tokenPath) ?? null;
  if (accepted === null || accountHeld(tokenPath) || uncertainAccounts.has(tokenPath) || signInsUnderWay.has(tokenPath) || ![...tokenWatchers.get(tokenPath) ?? []].some((watcher) => watcher.stamp === accepted)) return;
  const token = tokenSnapshot(tokenPath);
  if (!token?.usable || token.stamp === accepted || refusedTokens.get(tokenPath)?.has(token.stamp) || unacceptedTokens.get(tokenPath)?.has(token.stamp)) return;
  acceptedTokens.set(tokenPath, token.stamp);
  if (!persistSignInState(tokenPath)) acceptedTokens.set(tokenPath, accepted);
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
  const hadConfirmation = confirmedSignIns.has(tokenPath);
  if (!refusedBy) {
    confirmedSignIns.delete(tokenPath);
    nextSignInGeneration(tokenPath);
  } else if (confirmedSignIns.get(tokenPath)?.runtime === antigravityRuntimeIdentity(refusedBy)) confirmedSignIns.delete(tokenPath);
  const endedConfirmation = hadConfirmation && !confirmedSignIns.has(tokenPath);
  const stamp = currentTokenStamp(tokenPath);
  const refused = stamp !== null && (!seen || seen.stamp === stamp);
  if (refused) {
    refuseToken(tokenPath, stamp);
    if (acceptedTokens.get(tokenPath) === stamp) acceptedTokens.set(tokenPath, null);
  }
  if (!refused && !endedConfirmation) return void persistSignInState(tokenPath);
  commitTransition(tokenPath, { stamp: refused ? stamp : null, revoke: endedConfirmation });
}

/** Security: a refusal or sign-out takes effect on disk in independent durable steps, each of which alone leaves the
 * credential unavailable after a restart: the stored token is removed, the stored state is set aside when it grants a
 * confirmation, and a new state clears the accepted record. None of them needs more than the file system's rename and
 * unlink. If the new state cannot be stored, the transition stays pending and is retried; the account is unavailable
 * meanwhile. True when the new state is stored. */
function commitTransition(tokenPath: string, wanted: { stamp: string | "any" | null; revoke: boolean }): boolean {
  pendingTransitions.set(tokenPath, { stamp: wanted.stamp ?? "any", token: wanted.stamp !== null, revoke: wanted.revoke });
  const done = runPendingTransition(tokenPath);
  if (!done) {
    uncertainAccounts.add(tokenPath);
    console.warn("antigravity: a refusal or sign-out could not be fully stored; it will be retried");
    ensureRetryTimer();
  }
  return done;
}

function runPendingTransition(tokenPath: string): boolean {
  const pending = pendingTransitions.get(tokenPath);
  if (!pending) return true;
  if (pending.token) {
    const current = currentTokenStamp(tokenPath);
    if (pending.stamp === "any" || current === null || current === pending.stamp) {
      if (removeStoredToken(tokenPath)) pending.token = false;
    } else pending.token = false;
  }
  if (pending.revoke && revokeSignInState(tokenPath)) pending.revoke = false;
  const stored = persistSignInState(tokenPath);
  if (stored) {
    pending.revoke = false;
    clearSignInScratch(tokenPath);
  }
  if (!stored || pending.token) return false;
  pendingTransitions.delete(tokenPath);
  return true;
}

let runEndHooked = false;
const hookRunEnd = () => {
  if (runEndHooked) return;
  runEndHooked = true;
  process.on("exit", finishAntigravityRun);
};

/** A graceful shutdown: retries every pending transition, then marks this run clean in each account whose state it
 * wrote and that has nothing pending. A write that fails changes nothing, and the next start finds the run cut short. */
export function finishAntigravityRun(): void {
  retryAntigravityPendingTransitions();
  for (const tokenPath of loadedStates) {
    if (!accountsWithState.has(tokenPath) || pendingTransitions.has(tokenPath) || leaseFailed.has(tokenPath)) continue;
    if (!existsSync(dirname(dirname(tokenPath)))) continue;
    persistSignInState(tokenPath, true);
  }
}

function ensureRetryTimer(): void {
  if (retryTimer || !pendingTransitions.size) return;
  retryTimer = setInterval(() => {
    retryAntigravityPendingTransitions();
    if (!pendingTransitions.size && retryTimer) {
      clearInterval(retryTimer);
      retryTimer = undefined;
    }
  }, RETRY_MS);
  retryTimer.unref?.();
}

/** Retries every refusal and sign-out that did not finish on disk. Runs on a timer, when the account is used, and at a
 * graceful shutdown. */
export function retryAntigravityPendingTransitions(): void {
  for (const tokenPath of pendingTransitions.keys()) runPendingTransition(tokenPath);
}

/** Nothing is available for an account whose start-up write failed or whose refusal or sign-out is not stored yet. */
function accountHeld(tokenPath: string): boolean {
  if (pendingTransitions.has(tokenPath)) runPendingTransition(tokenPath);
  return pendingTransitions.has(tokenPath) || leaseFailed.has(tokenPath);
}

/** Security: sign-in runtimes that have not exited yet, by token path and the sign-in's key, from every provider instance
 * on that profile. `letGo` marks one no browser session can take any more: what it wrote is set aside once it exits. */
const signInRuntimes = new Map<string, Map<object, SignInRuntime>>();
type SignInRuntime = { letGo: boolean; stopped: Promise<void> };

const SIGN_IN_STOPPING = "An earlier Google sign-in for this account is still stopping. Try again in a moment.";
const SIGN_IN_NOT_SAVED = "Google sign-in could not be saved. Sign in again in a moment.";
const SIGN_OUT_NOT_SAVED = "Signing out could not be saved. Try again in a moment.";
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
  if (pendingTransitions.has(tokenPath)) runPendingTransition(tokenPath);
  if (pendingTransitions.has(tokenPath)) throw new PublicError(SIGN_IN_UNAVAILABLE, 503);
  if (leaseFailed.has(tokenPath) && !persistSignInState(tokenPath)) throw new PublicError(SIGN_IN_UNAVAILABLE, 503);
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
  const held = signInsUnderWay.get(tokenPath);
  if (key !== undefined && held?.key !== key) return;
  const earlier = { accepted: acceptedTokens.get(tokenPath) ?? null, refused: refusedTokens.get(tokenPath), unaccepted: unacceptedTokens.get(tokenPath), confirmed: confirmedSignIns.get(tokenPath) };
  refusedTokens.delete(tokenPath);
  signInsUnderWay.delete(tokenPath);
  nextSignInGeneration(tokenPath);
  const token = tokenSnapshot(tokenPath);
  const setAside = token !== null && unacceptedTokens.get(tokenPath)?.has(token.stamp) === true;
  if (!setAside) {
    unacceptedTokens.delete(tokenPath);
    acceptedTokens.set(tokenPath, token?.usable ? token.stamp : null);
  }
  if (setAside || token?.usable) {
    if (confirmedSignIns.get(tokenPath)?.owner === owner) confirmedSignIns.delete(tokenPath);
  } else confirmedSignIns.set(tokenPath, { owner, runtime: antigravityRuntimeIdentity(runtime) });
  if (persistSignInState(tokenPath)) {
    clearSignInScratch(tokenPath);
    uncertainAccounts.delete(tokenPath);
    pendingTransitions.delete(tokenPath);
    return;
  }
  // Security: a sign-in that cannot be stored does not happen. What was refused stays refused, a token it wrote is set
  // aside, and a restart finds the earlier stored state.
  for (const [memory, value] of [[refusedTokens, earlier.refused], [unacceptedTokens, earlier.unaccepted]] as const) {
    if (value) memory.set(tokenPath, value);
    else memory.delete(tokenPath);
  }
  acceptedTokens.set(tokenPath, earlier.accepted);
  if (earlier.confirmed) confirmedSignIns.set(tokenPath, earlier.confirmed);
  else confirmedSignIns.delete(tokenPath);
  const stamp = currentTokenStamp(tokenPath);
  if (stamp !== null && stamp !== held?.before) addStamp(unacceptedTokens, tokenPath, stamp);
  persistSignInState(tokenPath);
  throw new PublicError(SIGN_IN_NOT_SAVED, 503);
}

/** Drops the confirmation, only `owner`'s when given: a provider instance that replaced it may hold its own by now. */
export function forgetAntigravitySignIn(tokenPath: string, owner?: object): boolean {
  loadSignInState(tokenPath);
  const confirmed = confirmedSignIns.get(tokenPath);
  if (owner !== undefined) {
    // The instance goes away, as at a restart: the confirmation stays for the next instance of this account.
    if (confirmed?.owner === owner) confirmed.owner = STORED_OWNER;
    return true;
  }
  const hadConfirmation = confirmedSignIns.delete(tokenPath);
  acceptedTokens.set(tokenPath, null);
  nextSignInGeneration(tokenPath);
  return hadConfirmation ? commitTransition(tokenPath, { stamp: null, revoke: true }) : persistSignInState(tokenPath);
}

/** Signs the account out through the durable steps of `commitTransition`. False when the new state is not stored yet; the
 * account reads signed out anyway and the steps are retried. */
export function signOutAntigravity(tokenPath: string): boolean {
  loadSignInState(tokenPath);
  const hadConfirmation = confirmedSignIns.delete(tokenPath);
  acceptedTokens.set(tokenPath, null);
  nextSignInGeneration(tokenPath);
  return commitTransition(tokenPath, { stamp: "any", revoke: hadConfirmation });
}

export class AntigravitySignOutNotSaved extends PublicError {
  constructor() {
    super(SIGN_OUT_NOT_SAVED, 503);
  }
}

/** A provider instance starts for the account. A confirmation stored by an earlier run, or by an instance that went
 * away, is its own; one held by an instance that is still running is not carried over. */
export function adoptAntigravitySignIn(tokenPath: string, owner: object): void {
  loadSignInState(tokenPath);
  const confirmed = confirmedSignIns.get(tokenPath);
  if (confirmed?.owner === STORED_OWNER) confirmed.owner = owner;
  else if (confirmed) forgetAntigravitySignIn(tokenPath);
}

/** `runtime` is the one the account would run on now: a sign-in confirmed without a token counts on that runtime only,
 * and on any other the token file decides, as before. */
export async function antigravityProfileAuthenticated(profile: { tokenPath: string }, runtime?: Pick<AntigravityRuntime, "executablePath" | "harnessPath" | "version">): Promise<boolean> {
  // Security: nothing here awaits, so the token, its refusals and the sign-ins under way are read as one state.
  const { tokenPath } = profile;
  loadSignInState(tokenPath);
  if (accountHeld(tokenPath)) return false;
  const confirmed = confirmedSignIns.get(tokenPath);
  if (confirmed && runtime && confirmed.runtime === antigravityRuntimeIdentity(runtime)) return true;
  const token = tokenSnapshot(tokenPath);
  if (!token?.usable || refusedTokens.get(tokenPath)?.has(token.stamp) || unacceptedTokens.get(tokenPath)?.has(token.stamp)) return false;
  acceptRefreshedToken(tokenPath);
  if (accountsWithState.has(tokenPath) && acceptedTokens.get(tokenPath) !== token.stamp) return false;
  const held = signInsUnderWay.get(tokenPath);
  return !held || held.before === token.stamp;
}
