import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PAIRING_CODE_ALPHABET, readPairingInput } from "../shared/pairing-code.ts";
import { writeFileAtomic } from "./atomic.ts";
import { ensurePrivateDir } from "./data-dir.ts";
import type { SessionRegistry } from "./sessions.ts";

/** How long a setup code stays valid after the server first opens it, across restarts. */
export const SETUP_CODE_LIFETIME_MS = 7 * 24 * 3_600_000;

/** Security: codes that public docs and app copy print as examples; anyone could type them. */
const EXAMPLE_CODES = new Set(["7KQ2M9XDH4TP", "RR8YBLR6H939", "365443229495"]);
const MIN_DISTINCT_SYMBOLS = 6;

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** Reads SEIRA_SETUP_CODE and removes it from the environment, so no child process inherits it. */
export function takeSetupCode(env: NodeJS.ProcessEnv): string | undefined {
  const raw = env.SEIRA_SETUP_CODE;
  delete env.SEIRA_SETUP_CODE;
  const value = raw?.trim();
  return value ? value : undefined;
}

export function guessableSetupCode(code: string): boolean {
  if (EXAMPLE_CODES.has(code) || new Set(code).size < MIN_DISTINCT_SYMBOLS) return true;
  const forward = PAIRING_CODE_ALPHABET.repeat(2);
  const backward = [...forward].reverse().join("");
  return forward.includes(code) || backward.includes(code);
}

interface SetupRecord { used: string[]; opened: Record<string, number> }

function readRecord(file: string): SetupRecord | "unreadable" {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { used: [], opened: {} } : "unreadable";
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object") return "unreadable";
    const { used, opened = {} } = parsed as { used?: unknown; opened?: unknown };
    if (!Array.isArray(used) || !used.every((entry) => typeof entry === "string")) return "unreadable";
    if (!opened || typeof opened !== "object" || Array.isArray(opened)) return "unreadable";
    const times = Object.entries(opened);
    if (!times.every(([, at]) => typeof at === "number" && Number.isFinite(at))) return "unreadable";
    return { used, opened: Object.fromEntries(times) as Record<string, number> };
  } catch {
    return "unreadable";
  }
}

function writeRecord(dataDir: string, file: string, record: SetupRecord): void {
  ensurePrivateDir(dataDir);
  writeFileAtomic(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
}

/**
 * Security: the setup code is an admin credential for a server with no terminal. It opens only while the server has no
 * admin session, works once, ends when any admin session is issued, and expires SETUP_CODE_LIFETIME_MS after its first
 * opening. The code itself is never logged or stored; the data folder keeps only its sha256.
 */
export function openSetupCode(input: {
  raw: string | undefined;
  dataDir: string;
  sessions: Pick<SessionRegistry, "openPairing" | "cancelPairing" | "onSessionIssued" | "list">;
  host: "server" | "desktop" | "hosted" | "cloud";
  log: (line: string) => void;
  now?: () => number;
}): void {
  if (!input.raw) return;
  if (input.host !== "server") {
    const place = input.host === "desktop" ? "the desktop app" : input.host === "hosted" ? "a hosted workspace" : "a Seira Cloud home";
    input.log(`SEIRA_SETUP_CODE is not used in ${place}. The server ignores it.`);
    return;
  }
  const read = readPairingInput(input.raw);
  if (read.kind !== "code") {
    input.log("SEIRA_SETUP_CODE is not a pairing code. Use 12 random symbols from 23456789ABCDEFGHJKLMNPQRSTUVWXYZ, in the form XXXX-XXXX-XXXX.");
    return;
  }
  if (guessableSetupCode(read.code)) {
    input.log("SEIRA_SETUP_CODE is too easy to guess. Set 12 random symbols, not an example from the docs, and restart the server.");
    return;
  }
  const hash = sha256(read.code);
  const file = join(input.dataDir, "setup-code.json");
  const now = (input.now ?? Date.now)();
  const record = readRecord(file);
  if (record === "unreadable") {
    input.log("The record of used setup codes cannot be read. The server does not open a setup code.");
    return;
  }
  if (record.used.includes(hash)) {
    input.log("The setup code in SEIRA_SETUP_CODE is already used. To sign in with a setup code again, set a new value and restart the server.");
    return;
  }
  const spend = () => {
    const current = readRecord(file);
    if (current === "unreadable") throw new Error("The record of used setup codes cannot be read.");
    if (current.used.includes(hash)) return false;
    writeRecord(input.dataDir, file, { used: [...current.used, hash], opened: current.opened });
    return true;
  };
  if (input.sessions.list().some((session) => session.scopes.includes("admin"))) {
    try { spend(); } catch { /* the admin check refuses this code at every start */ }
    input.log("This server already has an admin, so the server does not open the setup code. An admin can pair more devices in Settings → Phone & devices.");
    return;
  }
  const openedAt = record.opened[hash] ?? now;
  const left = openedAt + SETUP_CODE_LIFETIME_MS - now;
  if (left <= 0) {
    input.log("The setup code in SEIRA_SETUP_CODE expired. Set a new value and restart the server.");
    return;
  }
  if (record.opened[hash] === undefined) {
    try {
      writeRecord(input.dataDir, file, { used: record.used, opened: { ...record.opened, [hash]: openedAt } });
    } catch {
      input.log("The record of used setup codes cannot be written. The server does not open a setup code.");
      return;
    }
  }
  const consumed = () => {
    spend();
    input.log("The setup code is used. It is no longer valid.");
  };
  const pairingId = input.sessions.openPairing({ code: read.code, scopes: ["admin", "client"], label: "Setup", ttlMs: left, consumed }).id;
  const stop = input.sessions.onSessionIssued((session) => {
    if (!session.scopes.includes("admin")) return;
    stop();
    if (input.sessions.cancelPairing(pairingId)) {
      try { spend(); } catch { /* cancelled in memory; the admin check refuses this code at the next start */ }
      input.log("An admin signed in another way. The setup code is no longer valid.");
    }
  });
  input.log("The setup code is open. Open the address of this server in a browser and type the code from SEIRA_SETUP_CODE. The code works one time.");
}
