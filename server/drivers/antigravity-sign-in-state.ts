import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** What a restart must not forget about an account's Google sign-in. Token identities are the stamps of
 * `antigravity-acp.ts`. `pending` is a sign-in that began and was neither taken nor set aside. */
export interface SignInState {
  /** The stamp of the one token a sign-in accepted. Written only by the durable commit of that acceptance. */
  accepted: string | null;
  refused: string[];
  unaccepted: string[];
  pending: { before: string | null } | null;
  confirmed: { runtime: string } | null;
  /** The run of the process that wrote this state. `clean` is written only at a graceful shutdown with nothing pending.
   * Missing in a state from before runs were recorded. */
  run?: { epoch: string; clean: boolean } | null;
}

const stateFile = (tokenPath: string) => join(dirname(dirname(tokenPath)), "seira-sign-in.json");

const stampList = (value: unknown): string[] | null => (Array.isArray(value) && value.every((entry) => typeof entry === "string") ? value : null);

const scratchPrefix = (file: string) => `${basename(file)}.`;
const revokedName = (file: string) => `${basename(file)}.revoked`;
const scratchLeft = (file: string): boolean => {
  try {
    return readdirSync(dirname(file)).some((name) => name === revokedName(file) || (name.startsWith(scratchPrefix(file)) && name.endsWith(".tmp")));
  } catch {
    return false;
  }
};

/** `absent`: no state was ever stored, an account from before the state existed. `untrusted`: a file that cannot be
 * read or parsed, or a scratch file of a commit that did not finish: what the stored file says may be out of date. */
export type StoredSignInState = { kind: "absent" } | { kind: "untrusted" } | { kind: "stored"; state: SignInState };

export function readSignInState(tokenPath: string): StoredSignInState {
  const file = stateFile(tokenPath);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return { kind: "untrusted" };
    return scratchLeft(file) ? { kind: "untrusted" } : { kind: "absent" };
  }
  if (scratchLeft(file)) return { kind: "untrusted" };
  try {
    const value = JSON.parse(text) as Record<string, any> | null;
    const refused = stampList(value?.refused);
    const unaccepted = stampList(value?.unaccepted);
    const accepted = value?.accepted;
    const pending = value?.pending;
    const confirmed = value?.confirmed;
    const run = value?.run ?? null;
    if (run !== null && !(typeof run?.epoch === "string" && typeof run?.clean === "boolean")) return { kind: "untrusted" };
    if (!refused || !unaccepted) return { kind: "untrusted" };
    if (accepted !== null && typeof accepted !== "string") return { kind: "untrusted" };
    if (pending !== null && !(typeof pending?.before === "string" || pending?.before === null)) return { kind: "untrusted" };
    if (confirmed !== null && typeof confirmed?.runtime !== "string") return { kind: "untrusted" };
    return {
      kind: "stored",
      state: { accepted, refused, unaccepted, pending: pending === null ? null : { before: pending.before }, confirmed: confirmed === null ? null : { runtime: confirmed.runtime }, ...(run === null ? {} : { run: { epoch: run.epoch, clean: run.clean } }) },
    };
  } catch {
    return { kind: "untrusted" };
  }
}

/** Removes the scratch files of commits that did not finish and the revoked state. Only after a state that replaces everything is stored. */
export function clearSignInScratch(tokenPath: string): void {
  const file = stateFile(tokenPath);
  try {
    for (const name of readdirSync(dirname(file))) if (name === revokedName(file) || (name.startsWith(scratchPrefix(file)) && name.endsWith(".tmp"))) rmSync(join(dirname(file), name), { force: true });
  } catch {}
}

function syncDirectory(directory: string): void {
  // Windows cannot open a directory; its rename is already as durable as the file system makes it.
  if (process.platform === "win32") return;
  const fd = openSync(directory, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Stores the state durably; the file stays even when nothing is held, since its absence means an account from before
 * the state existed. The new contents are written to a
 * scratch file and synced, the scratch file replaces the stored one, and the folder is synced: a reader after a crash
 * finds the earlier state or this one, never a part of either. False when any step failed; the stored state is then
 * the earlier one, or this one if only the last sync failed. */
export function writeSignInState(tokenPath: string, state: SignInState): boolean {
  const file = stateFile(tokenPath);
  const scratch = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const fd = openSync(scratch, "w", 0o600);
    try {
      writeSync(fd, JSON.stringify(state));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(scratch, file);
    syncDirectory(dirname(file));
    return true;
  } catch {
    try { rmSync(scratch, { force: true }); } catch {}
    return false;
  }
}

/** Takes the stored token out of use: removes it, then syncs its folder. Neither step needs free space. False when
 * either step failed; a token that is already gone counts as removed. */
export function removeStoredToken(tokenPath: string): boolean {
  try {
    try {
      unlinkSync(tokenPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    syncDirectory(dirname(tokenPath));
    return true;
  } catch {
    return false;
  }
}

/** Takes the stored state out of use without writing anything: the file is renamed to a set-aside name and the folder
 * synced, so a restart finds no trustworthy state. Neither step needs free space. False when either step failed; a
 * state that is not there counts as revoked. */
export function revokeSignInState(tokenPath: string): boolean {
  const file = stateFile(tokenPath);
  try {
    try {
      renameSync(file, `${file}.revoked`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    syncDirectory(dirname(file));
    return true;
  } catch {
    return false;
  }
}
