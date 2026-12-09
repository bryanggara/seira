import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";

/** What a restart must not forget about an account's Google sign-in. Token identities are the stamps of
 * `antigravity-acp.ts`. `pending` is a sign-in that began and was neither taken nor set aside. */
export interface SignInState {
  refused: string[];
  unaccepted: string[];
  pending: { before: string | null } | null;
  confirmed: { runtime: string } | null;
}

const stateFile = (tokenPath: string) => join(dirname(dirname(tokenPath)), "seira-sign-in.json");

const stampList = (value: unknown): string[] | null => (Array.isArray(value) && value.every((entry) => typeof entry === "string") ? value : null);

/** The stored state, an empty one when none was stored, and null when the file cannot be trusted. */
export function readSignInState(tokenPath: string): SignInState | null {
  let text: string;
  try {
    text = readFileSync(stateFile(tokenPath), "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { refused: [], unaccepted: [], pending: null, confirmed: null } : null;
  }
  try {
    const value = JSON.parse(text) as Record<string, any> | null;
    const refused = stampList(value?.refused);
    const unaccepted = stampList(value?.unaccepted);
    const pending = value?.pending;
    const confirmed = value?.confirmed;
    if (!refused || !unaccepted) return null;
    if (pending !== null && !(typeof pending?.before === "string" || pending?.before === null)) return null;
    if (confirmed !== null && typeof confirmed?.runtime !== "string") return null;
    return { refused, unaccepted, pending: pending === null ? null : { before: pending.before }, confirmed: confirmed === null ? null : { runtime: confirmed.runtime } };
  } catch {
    return null;
  }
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

/** Stores the state durably, or removes the file when there is nothing to keep. The new contents are written to a
 * scratch file and synced, the scratch file replaces the stored one, and the folder is synced: a reader after a crash
 * finds the earlier state or this one, never a part of either. False when any step failed; the stored state is then
 * the earlier one, or this one if only the last sync failed. */
export function writeSignInState(tokenPath: string, state: SignInState): boolean {
  const file = stateFile(tokenPath);
  const scratch = `${file}.${process.pid}.tmp`;
  try {
    if (!state.refused.length && !state.unaccepted.length && !state.pending && !state.confirmed) {
      rmSync(file, { force: true });
      syncDirectory(dirname(file));
      return true;
    }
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
