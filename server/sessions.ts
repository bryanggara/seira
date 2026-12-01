// Pairing codes (60-bit, single use, 10 min unless asked for up to a day), sessions (256-bit, only the sha256 stored) and stream tickets (EventSource cannot set headers).
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "./atomic.ts";
import { teamSessionExpiresAt, type TeamMember, type TeamRole } from "./cloud-team.ts";
import {
  formatPairingCode,
  hasPairingCredentialPrefix,
  normalizePairingCode,
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  PAIRING_CREDENTIAL_PREFIX,
  PAIRING_INPUT_PROBLEM_CODE,
  PAIRING_INPUT_PROBLEM_KEY,
  readPairingInput,
  type PairingErrorCode,
} from "../shared/pairing-code.ts";
import { userError, type UserError } from "./user-errors.ts";
import { sentWireName } from "../electron/phone-wire-names.mjs";
import { PublicError } from "./public-error.ts";

export type Scope = "admin" | "client";
export const SCOPES: readonly Scope[] = ["admin", "client"];

export { formatPairingCode, normalizePairingCode, PAIRING_CODE_ALPHABET, PAIRING_CODE_LENGTH, PAIRING_CREDENTIAL_PREFIX };
export const PAIRING_CODE_TTL_MS = 10 * 60_000;
export const PAIRING_CODE_MAX_TTL_MS = 24 * 3_600_000;
/** Not clamped: an invalid value falls back to the default, so a typo never becomes a policy. */
export function daysMs(value: string | undefined, fallbackDays: number): number {
  const days = Number(value);
  const ok = Number.isInteger(days) && days >= 1 && days <= 3650;
  return (ok ? days : fallbackDays) * 24 * 60 * 60_000;
}
/** SEIRA_SESSION_TTL_DAYS (default 30): a session used with half its term or less left renews for the full term. */
export const SESSION_TTL_MS = daysMs(process.env.SEIRA_SESSION_TTL_DAYS, 30);
/** SEIRA_SESSION_MAX_DAYS (default 180): renewal never passes this, so a stolen cookie has a bounded life. */
export const SESSION_MAX_AGE_MS = daysMs(process.env.SEIRA_SESSION_MAX_DAYS, 180);
export const SESSION_RENEW_WHEN_LEFT_MS = SESSION_TTL_MS / 2;
/** A team session the roster check keeps alive was used within this long. */
const TEAM_ACTIVE_MS = 60 * 60_000;

export function cookieMaxAgeSeconds(session: { expiresAt: number }, now = Date.now()): number {
  return Math.max(1, Math.floor((session.expiresAt - now) / 1000));
}
export const STREAM_TICKET_TTL_MS = 5 * 60_000;
type Lockout = { readonly failures: number; readonly windowMs: number; readonly lockMs: number };
/** Slow-down only: a 60-bit code cannot be guessed online in a day, and sources are shared (NAT), so the lock stays short. */
export const PAIRING_LOCKOUT: Lockout = { failures: 5, windowMs: 5 * 60_000, lockMs: 5 * 60_000 };
/** Everything else a source can get wrong here: an email sign-in, a Cloud home's request signature. */
export const LOCKOUT: Lockout = { failures: 10, windowMs: 60_000, lockMs: 60_000 };
/** windowStart and lockedUntil are on the elapsed-time clock of the store, not dates. */
type Failures = Map<string, { count: number; windowStart: number; lockedUntil: number }>;
/** Behind a proxy that names no client, every visitor arrives as loopback (or over IPC, "unknown"). Locking that address
 * would let a stranger lock the owner out, so their wrong codes burn the open codes instead and a new one is made. */
const UNNAMED_SOURCES = "unnamed sources";
function unnamedSource(source: string): boolean {
  return source === "unknown" || source === "::1" || /^(?:::ffff:)?127\./.test(source);
}
/** A consumed code re-presented with the same client-made attempt id gets the same answer; sharing an address is not enough. */
export const EXCHANGE_REPLAY_MS = 60_000;
export const MAX_STREAM_TICKETS_PER_SESSION = 5;
const LAST_SEEN_WRITE_INTERVAL_MS = 60_000;

const scopeSchema = z.enum(["admin", "client"]);

const sessionSchema = z.object({
  id: z.string().min(1),
  tokenHash: z.string().length(64),
  label: z.string().max(80),
  scopes: z.array(scopeSchema).min(1),
  createdAt: z.number(),
  lastSeenAt: z.number(),
  expiresAt: z.number(),
  userId: z.string().max(256).optional(),
  email: z.string().max(320).optional(),
  /** `portal`: set only by the internal verified-portal issuance path. `team`: the Admin's signed member claim on a
   * Team Cloud. Never by email or pairing input. */
  membershipAuthority: z.enum(["portal", "team"]).optional(),
  /** A Team Cloud session's role in the team, from the Admin's claim. */
  teamRole: z.enum(["owner", "admin", "member"]).optional(),
  /** A team session opened with a code its member made (their phone): when the Admin last vouched for that member. The
   * session ends within the hour of it; each new Admin-signed pairing of the same member, in the same role, moves it. */
  memberCheckedAt: z.number().optional(),
  /** A team session the Admin's roster check (cloud-team-roster.ts) last found its member in the team, at this role: it ends
   * within the hour of that, so a browser or app in use stays signed in with no new pairing. */
  vouchedAt: z.number().optional(),
  /** A browser sign-in (PairingCode `browser`): accepted only as its browser's cookie, never as a bearer token. */
  cookieOnly: z.literal(true).optional(),
  owner: z.string().max(254).optional(),
  /** A Team Cloud's sign-in for moving one bot in (server/team-move-in.ts): it reaches that bot's move routes only. */
  moveIn: z.string().regex(/^[\w-]{1,128}$/).optional(),
  /** An access token for a script (`seira token create`): it ends at expiresAt and never renews. */
  token: z.literal(true).optional(),
  /** A paired device's sign-in (see PairingCode.device): the paired-device limits apply to it whatever headers it sends. */
  pairedDevice: z.literal(true).optional(),
  /** A sign-in to download one finished backup export and nothing else (server/workspace-backup-move-out.ts); the value is the export's id. */
  moveOut: z.string().regex(/^[\w-]{36}$/).optional(),
});

/** Each record is checked on its own with sessionSchema, so one bad record does not end the others. */
const fileSchema = z.object({ version: z.literal(1), sessions: z.array(z.unknown()) });

export type SessionRecord = z.infer<typeof sessionSchema>;

/** The paired-device limits apply to this session: its pairing marked it, or a Team Cloud member's own code opened it. */
export function isPairedDeviceSession(record: SessionRecord): boolean {
  return record.pairedDevice === true || (record.membershipAuthority === "team" && record.memberCheckedAt !== undefined);
}

/** What the UI may see: never the hash. */
export interface PublicSession {
  id: string;
  label: string;
  scopes: Scope[];
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  email?: string;
  owner?: string;
  teamRole?: TeamRole;
  token?: true;
  /** Who this device belongs to, when the server can tell and it is not just the device's own label. */
  person?: string;
}

export interface PairingCode {
  id: string;
  codeHash: string;
  credentialHash: string;
  scopes: Scope[];
  label: string;
  createdAt: number;
  expiresAt: number;
  /** Only a browser sign-in redeems it, only by its credential, and a browser sign-in redeems no other window. */
  browser?: true;
  owner?: string;
  /** A Team Cloud's pairing: the Admin's signed member claim, bound to the session it opens. */
  member?: TeamMember;
  /** A code a member made from their own session: when the Admin last vouched for them. Absent on the Admin's own. */
  memberCheckedAt?: number;
  /** The session it opens is an access token that lasts exactly this long. */
  tokenTtlMs?: number;
  /** Security invariant: the paired-device mark fails closed. "phone": every session it opens is marked. "computer": none
   * is. Absent: a session redeemed without a browser cookie is marked. Only a host that opens a code for a computer
   * alone may say "computer"; an access token's code is a computer's unless a phone opens it. */
  device?: PairingDevice;
  /** Runs once, in memory only, after the code is spent and before any session exists. A throw leaves the code spent and issues no session. */
  consumed?: () => void;
}

export type PairingDevice = "phone" | "computer";

function marksPairedDevice(pairing: PairingCode, cookie: boolean): boolean {
  if (pairing.device) return pairing.device === "phone";
  return !pairing.browser && !cookie;
}

export interface PublicPairing {
  id: string;
  label: string;
  scopes: Scope[];
  createdAt: number;
  expiresAt: number;
}

/** One saved label change: both labels are read in the same save, so a concurrent rename cannot sit between them. */
export interface SessionRename { id: string; before: string; after: string }

export type ExchangeResult =
  | { ok: true; token: string; session: PublicSession }
  | ({ ok: false; status: 400 | 401 | 403 | 429; code: PairingErrorCode } & UserError);

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
/** The English fallback's clock; a client words `until` in its own time zone. */
const utcClock = (at: number) => `${new Date(at).toISOString().slice(11, 16)} UTC`;

const LABEL_MAX = 80;
/** Controls, direction marks, invisible fillers and code points that are not valid text (lone surrogates, noncharacters).
 * Joiners (U+200C, U+200D) and variation selectors stay inside a name: scripts and emoji need them. */
const HIDDEN_IN_LABEL = /[\p{Cc}\p{Cs}\p{Noncharacter_Code_Point}\u00ad\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e007f}]|\u034f|[\u{e0100}-\u{e01ef}]/gu;
const SHOWN_IN_LABEL = /[\p{L}\p{N}\p{P}\p{S}]/u;
/** Nothing to attach to at the start (marks, joiners, variation selectors), and nothing to join at the end. */
const LOOSE_AT_START = /^(?:\s|\p{M}|\u200c|\u200d)+/u;
const LOOSE_AT_END = /(?:\s|\u200c|\u200d)+$/u;

/** Every rule below runs on the text that is stored, so a cut or a trim cannot bring back what an earlier step removed. */
const tidyLabel = (text: string) => text.replace(HIDDEN_IN_LABEL, "").normalize("NFC").replace(LOOSE_AT_START, "").replace(LOOSE_AT_END, "");

/** A device label for display only: who the device belongs to comes from the session's email and id, never from this text.
 * Empty when nothing a person can see is left. The cut is by whole characters, so it never splits an emoji.
 * Running it on its own result changes nothing. */
function deviceLabel(value: string | undefined): string {
  const clean = tidyLabel(value ?? "");
  let cut = "";
  for (const character of clean) {
    if (cut.length + character.length > LABEL_MAX) break;
    cut += character;
  }
  const label = tidyLabel(cut);
  return SHOWN_IN_LABEL.test(label) ? label : "";
}

function sameDigest(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
}

/** 12 symbols, rejection-sampled so every symbol is equally likely. */
export function generatePairingCode(): string {
  const limit = Math.floor(256 / PAIRING_CODE_ALPHABET.length) * PAIRING_CODE_ALPHABET.length;
  let code = "";
  while (code.length < PAIRING_CODE_LENGTH) {
    for (const byte of randomBytes(PAIRING_CODE_LENGTH)) {
      if (byte >= limit) continue;
      code += PAIRING_CODE_ALPHABET[byte % PAIRING_CODE_ALPHABET.length];
      if (code.length === PAIRING_CODE_LENGTH) break;
    }
  }
  return code;
}

/** 9 + 43 characters: the Android companion checks that length exactly. */
export function generatePairingCredential(): string {
  return `${PAIRING_CREDENTIAL_PREFIX}${randomBytes(32).toString("base64url")}`;
}

export function isPairingCredential(value: string): boolean {
  return hasPairingCredentialPrefix(value);
}

function publicSession(record: SessionRecord, personName?: (record: SessionRecord) => string): PublicSession {
  const view: PublicSession = {
    id: record.id,
    label: record.label,
    scopes: [...record.scopes],
    createdAt: record.createdAt,
    lastSeenAt: record.lastSeenAt,
    expiresAt: record.expiresAt,
  };
  if (record.email) view.email = record.email;
  if (record.owner) view.owner = record.owner;
  if (record.teamRole) view.teamRole = record.teamRole;
  if (record.token) view.token = true;
  const person = personName?.(record).trim();
  if (person && person !== record.label) view.person = person;
  return view;
}

export interface PairingRequest {
  label?: string;
  scopes?: Scope[];
  ttlMs?: number;
  tokenTtlMs?: number;
  device?: PairingDevice;
}

const DAY_MS = 24 * 3_600_000;
const within = (value: unknown, min: number, max: number): number | null | undefined =>
  value === undefined ? undefined : typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : null;

/** POST /api/auth/pairing's body: `ttlMs` keeps the code open up to a day; `tokenTtlMs` makes the session it opens an
 * access token, bounded by SEIRA_SESSION_MAX_DAYS like every session; `device` says who the code is for (PairingCode.device). */
export function pairingRequest(body: unknown): PairingRequest | { error: string } {
  const record: Record<string, unknown> = body && typeof body === "object" && !Array.isArray(body) ? Object(body) : {};
  const ttlMs = within(record.ttlMs, 60_000, PAIRING_CODE_MAX_TTL_MS);
  if (ttlMs === null) return { error: "ttlMs must be a whole number of milliseconds, from one minute to 24 hours" };
  const tokenTtlMs = within(record.tokenTtlMs, 60_000, SESSION_MAX_AGE_MS);
  if (tokenTtlMs === null) return { error: `a token lasts from one minute to ${Math.floor(SESSION_MAX_AGE_MS / DAY_MS)} days on this server (SEIRA_SESSION_MAX_DAYS)` };
  const scopes = Array.isArray(record.scopes) ? record.scopes.filter((v): v is Scope => v === "admin" || v === "client") : undefined;
  return {
    ...(typeof record.label === "string" ? { label: record.label } : {}), ...(scopes ? { scopes } : {}),
    ...(ttlMs !== undefined ? { ttlMs } : {}), ...(tokenTtlMs !== undefined ? { tokenTtlMs } : {}),
    ...(record.device === "phone" || record.device === "computer" ? { device: record.device } : {}),
  };
}

export type EmailScopesResolver = (email: string) => readonly Scope[] | null;
export interface SessionStoreOptions {
  file: string;
  now?: () => number;
  /** Elapsed time for the lockouts (failure windows and locks). Default: `performance.now()`, which a change of the system
   * clock does not move. When only `now` is given (tests), the lockouts follow it. */
  elapsed?: () => number;
  emailScopes?: EmailScopesResolver;
  emailScopesSnapshot?: () => EmailScopesResolver;
  portalMembership?: boolean;
  /** Between membershipChanged() calls, the hot paths (each request, stream frame and liveness check) recheck email
   * membership at most this often. Default 0: every call. */
  recheckMs?: number;
}

export class SessionRegistry {
  private sessions: SessionRecord[] = [];
  private pairings: PairingCode[] = [];
  private tickets = new Map<string, { sessionId: string; expiresAt: number }>();
  private failures: Failures = new Map();
  private codeFailures: Failures = new Map();
  private replays: Array<{ codeHash: string; attemptId: string; browser: boolean; result: ExchangeResult; expiresAt: number }> = [];
  private readonly onRevoked = new Set<(sessionId: string) => void>();
  private readonly onRenamed = new Set<(change: SessionRename) => void>();
  private readonly onIssued = new Set<(session: Pick<SessionRecord, "id" | "scopes" | "email" | "teamRole" | "membershipAuthority">) => void>();
  private lastSeenWrites = new Map<string, number>();
  private readonly now: () => number;
  private readonly elapsed: () => number;
  private readonly options: SessionStoreOptions;
  private readonly openMarker: string;
  private closed = false;
  private adminOnly: UserError | null = null;
  private membershipCheckedAt = -Infinity;

  // No parameter properties: Node's strip-only TypeScript mode only erases types.
  constructor(options: SessionStoreOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    // The lockouts count elapsed time, so a clock set back does not stretch a lock and a clock set forward does not end it.
    // Session expiry stays on the wall clock: it is a date a person can read.
    this.elapsed = options.elapsed ?? (options.now ? options.now : () => performance.now());
    this.openMarker = `${options.file}.open`;
    const unclean = existsSync(this.openMarker);
    try {
      mkdirSync(dirname(options.file), { recursive: true, mode: 0o700 });
      // Write the guard before accepting any persisted bearer, so an unclean restart sees it.
      writeFileAtomic(this.openMarker, "Session registry is open.\n", { mode: 0o600 });
      this.syncDirectory();
    } catch {
      throw new Error("Could not establish safe session storage.");
    }
    this.load(!unclean);
    this.revalidateEmailSessions();
  }

  private load(restoreAccounts: boolean): void {
    if (!existsSync(this.options.file)) return;
    let text: string;
    try {
      text = readFileSync(this.options.file, "utf8");
    } catch {
      console.error("Could not read the session file. No saved session was restored.");
      return;
    }
    let records: unknown[] | null = null;
    try {
      const raw: unknown = JSON.parse(text);
      const shape = fileSchema.safeParse(raw);
      if (shape.success) records = shape.data.sessions;
    } catch {
      // Not JSON: handled below, with the same keep-a-copy path as a wrong shape.
    }
    if (records === null) {
      this.keepDamagedCopy(text);
      console.error("The session file could not be read. No saved session was restored; a copy was kept next to it.");
      return;
    }
    // Each record stands alone: one bad record must not end every other sign-in. A dropped record is never restored.
    const valid: SessionRecord[] = [];
    for (const record of records) {
      const one = sessionSchema.safeParse(record);
      if (one.success) valid.push(one.data);
    }
    const invalid = records.length - valid.length;
    if (invalid > 0) {
      this.keepDamagedCopy(text);
      console.error(`The session file had ${invalid} invalid ${invalid === 1 ? "record" : "records"}. ${invalid === 1 ? "It was" : "They were"} dropped and ${valid.length} kept; a copy of the file was kept next to it.`);
    }
    // A move-out sign-in lives in memory only: a file that names one is not ours to honour.
    const restorable = valid.filter(session => !session.moveOut);
    const kept = restorable.filter(session => restoreAccounts || (session.email === undefined && session.userId === undefined));
    this.sessions = kept;
    const ended = restorable.length - kept.length;
    if (ended > 0) {
      console.warn(`The server did not stop cleanly last time. ${ended} email or account sign-in${ended === 1 ? " was" : "s were"} ended for safety; those people sign in again. Pairing sessions stay valid.`);
    }
  }

  /** The next persist() writes over the file, so a file that was not read cleanly is kept first (owner-only). */
  private keepDamagedCopy(text: string): void {
    try {
      writeFileAtomic(`${this.options.file}.damaged-${Date.now()}`, text, { mode: 0o600 });
    } catch {
      console.error("Could not keep a copy of the damaged session file.");
    }
  }

  private syncDirectory(): void {
    // Windows exposes no directory fsync: no power-loss guarantee is claimed there.
    if (process.platform === "win32") return;
    const fd = openSync(dirname(this.options.file), "r");
    try { fsyncSync(fd); } finally { closeSync(fd); }
  }

  /** Atomic write, owner-only, directory owner-only. */
  private persist(): void {
    if (this.closed) throw new Error("Session registry is closed.");
    const dir = dirname(this.options.file);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileAtomic(this.options.file, JSON.stringify({ version: 1, sessions: this.sessions.filter((session) => !session.moveOut) }, null, 2) + "\n", { mode: 0o600 });
    this.syncDirectory();
  }

  /** Call after HTTP/stream shutdown. Never remove the open marker before the reduced set is saved. */
  close(): void {
    if (this.closed) return;
    try {
      this.revalidateEmailSessions();
      this.persist();
      unlinkSync(this.openMarker);
      this.closed = true;
    } catch {
      throw new Error("Could not safely close session storage.");
    }
  }

  private prune(): void {
    this.recheckMembership();
    const now = this.now(), elapsed = this.elapsed();
    this.pairings = this.pairings.filter((p) => p.expiresAt > now);
    this.replays = this.replays.filter((r) => r.expiresAt > now);
    for (const [hash, ticket] of this.tickets) if (ticket.expiresAt <= now) this.tickets.delete(hash);
    for (const [failures, policy] of [[this.failures, LOCKOUT], [this.codeFailures, PAIRING_LOCKOUT]] as const) {
      for (const [source, entry] of failures) {
        if (entry.lockedUntil <= elapsed && elapsed - entry.windowStart > policy.windowMs) failures.delete(source);
      }
    }
    const expired = this.sessions.filter((s) => s.expiresAt <= now);
    if (expired.length) {
      this.sessions = this.sessions.filter((s) => s.expiresAt > now);
      for (const s of expired) this.forget(s.id);
      try {
        this.persist();
      } catch {
        // The heartbeat reaches prune() through isLive(), where an escaping write failure would exit the process.
        console.error("Could not persist session pruning.");
      }
    }
  }

  /** Every session opened from now on, by pairing or sign-in. */
  onSessionIssued(listener: (session: Pick<SessionRecord, "id" | "scopes" | "email" | "teamRole" | "membershipAuthority">) => void): () => void {
    this.onIssued.add(listener);
    return () => this.onIssued.delete(listener);
  }

  onSessionRevoked(listener: (sessionId: string) => void): () => void {
    this.onRevoked.add(listener);
    return () => this.onRevoked.delete(listener);
  }

  /** Called once for each label change that is saved, with the label it replaced and the label it saved. */
  onSessionRenamed(listener: (change: SessionRename) => void): () => void {
    this.onRenamed.add(listener);
    return () => this.onRenamed.delete(listener);
  }

  private forget(sessionId: string): void {
    this.lastSeenWrites.delete(sessionId);
    for (const [hash, ticket] of this.tickets) if (ticket.sessionId === sessionId) this.tickets.delete(hash);
    for (const listener of this.onRevoked) listener(sessionId);
  }

  /** From now on nothing without admin scope is opened, redeemed, issued or accepted; the caller revokes stored sessions. */
  requireAdmin(refusal: UserError): void {
    this.adminOnly = refusal;
  }

  private personal(scopes: readonly Scope[]): boolean {
    return this.adminOnly !== null && !scopes.includes("admin");
  }

  private refusePersonal(scopes: readonly Scope[]): void {
    if (this.personal(scopes)) {
      const { error, ...fields } = this.adminOnly!;
      throw Object.assign(new PublicError(error, 403), { code: "cloud_personal", ...fields });
    }
  }

  openPairing(input: { scopes?: Scope[]; label?: string; ttlMs?: number; tokenTtlMs?: number; browser?: boolean; owner?: string; member?: TeamMember; memberCheckedAt?: number; device?: PairingDevice; code?: string; consumed?: () => void } = {}): { id: string; code: string; credential: string; expiresAt: number } {
    this.prune();
    const now = this.now();
    const code = input.code ?? generatePairingCode();
    const credential = generatePairingCredential();
    const scopes = input.scopes?.length ? [...new Set(input.scopes)] : [...SCOPES];
    this.refusePersonal(scopes);
    const token = input.tokenTtlMs !== undefined && !input.browser && !input.member;
    const device = input.device === "phone" || !token ? input.device : "computer";
    const pairing: PairingCode = {
      id: randomUUID(),
      codeHash: sha256(code),
      credentialHash: sha256(credential),
      scopes,
      label: deviceLabel(input.label),
      createdAt: now,
      expiresAt: now + (input.ttlMs ?? PAIRING_CODE_TTL_MS),
      ...(input.browser ? { browser: true as const, ...(input.owner ? { owner: input.owner } : {}) } : {}),
      ...(input.member ? { member: input.member, ...(input.memberCheckedAt !== undefined ? { memberCheckedAt: input.memberCheckedAt } : {}) } : {}),
      ...(token ? { tokenTtlMs: input.tokenTtlMs } : {}),
      ...(device && !input.browser ? { device } : {}),
      ...(input.consumed ? { consumed: input.consumed } : {}),
    };
    this.pairings.push(pairing);
    return { id: pairing.id, code, credential, expiresAt: pairing.expiresAt };
  }

  openPairings(): PublicPairing[] {
    this.prune();
    return this.pairings.map((p) => ({ id: p.id, label: p.label, scopes: [...p.scopes], createdAt: p.createdAt, expiresAt: p.expiresAt }));
  }

  /** Only a browser sign-in's 256-bit credential matches, so this consumes nothing and counts toward no lockout. */
  previewBrowserSignIn(credential: string): { owner: string | null; expiresAt: number } | null {
    this.prune();
    if (!isPairingCredential(credential)) return null;
    const presented = sha256(credential);
    const pairing = this.pairings.find((p) => p.browser === true && sameDigest(p.credentialHash, presented));
    return pairing ? { owner: pairing.owner ?? null, expiresAt: pairing.expiresAt } : null;
  }

  cancelPairing(id: string): boolean {
    const before = this.pairings.length;
    this.pairings = this.pairings.filter((p) => p.id !== id);
    return this.pairings.length !== before;
  }

  failureSources(): string[] {
    this.prune();
    return [...new Set([...this.failures.keys(), ...this.codeFailures.keys()])];
  }

  private lockState(failures: Failures, source: string): { locked: boolean; retryAfterMs: number } {
    const entry = failures.get(source);
    if (!entry) return { locked: false, retryAfterMs: 0 };
    const now = this.elapsed();
    if (entry.lockedUntil > now) return { locked: true, retryAfterMs: entry.lockedUntil - now };
    return { locked: false, retryAfterMs: 0 };
  }

  private recordFailure(failures: Failures, policy: Lockout, source: string): void {
    const now = this.elapsed();
    const entry = failures.get(source) ?? { count: 0, windowStart: now, lockedUntil: 0 };
    if (now - entry.windowStart > policy.windowMs) {
      entry.count = 0;
      entry.windowStart = now;
    }
    entry.count += 1;
    if (entry.count >= policy.failures) {
      entry.lockedUntil = now + policy.lockMs;
      entry.count = 0;
      entry.windowStart = now;
    }
    failures.set(source, entry);
  }

  private wrongFromUnnamed(): void {
    this.recordFailure(this.codeFailures, PAIRING_LOCKOUT, UNNAMED_SOURCES);
    const entry = this.codeFailures.get(UNNAMED_SOURCES);
    if (!entry || entry.lockedUntil <= this.elapsed()) return;
    this.pairings = this.pairings.filter((p) => p.browser === true);
    this.codeFailures.delete(UNNAMED_SOURCES);
  }

  /** `cookie`: the caller redeems into a browser cookie. */
  exchange(input: { code: string; label: string; source: string; fallbackLabel?: string; attemptId?: string; browser?: boolean; cookie?: boolean }): ExchangeResult {
    this.prune();
    const now = this.now();
    const read = readPairingInput(input.code);
    if (read.kind === "wrong" && read.problem !== "notACode") return { ok: false, status: 400, code: PAIRING_INPUT_PROBLEM_CODE[read.problem], ...userError(PAIRING_INPUT_PROBLEM_KEY[read.problem]) };
    // A credential is hashed as presented: normalizePairingCode folds 0 to O and 1 to I, which would merge distinct secrets.
    const presented = sha256(read.kind === "credential" ? read.credential : read.kind === "code" ? read.code : normalizePairingCode(input.code));
    const browser = input.browser === true;
    const attemptId = typeof input.attemptId === "string" && /^[\w-]{8,64}$/.test(input.attemptId) ? input.attemptId : null;
    const replay = attemptId ? this.replays.find((r) => r.attemptId === attemptId && r.browser === browser && sameDigest(r.codeHash, presented)) : undefined;
    if (replay) return replay.result;
    const unnamed = unnamedSource(input.source);
    const lock = unnamed ? { locked: false, retryAfterMs: 0 } : this.lockState(this.codeFailures, input.source);
    if (lock.locked) {
      const until = now + lock.retryAfterMs;
      return { ok: false, status: 429, code: "pairing_too_many", ...userError("serverError.pair.tooMany", { seconds: Math.ceil(lock.retryAfterMs / 1000), until, time: utcClock(until) }) };
    }
    const index = this.pairings.findIndex((p) => (p.browser === true) === browser &&
      (sameDigest(p.credentialHash, presented) || (!p.browser && sameDigest(p.codeHash, presented))));
    if (index < 0) {
      if (unnamed) this.wrongFromUnnamed();
      else this.recordFailure(this.codeFailures, PAIRING_LOCKOUT, input.source);
      return { ok: false, status: 401, code: "pairing_code_wrong", ...userError("serverError.pair.codeWrong") };
    }
    const [pairing] = this.pairings.splice(index, 1);
    this.codeFailures.delete(input.source);
    if (this.personal(pairing.scopes)) return { ok: false, status: 403, code: "cloud_personal", ...this.adminOnly! };
    pairing.consumed?.();
    const token = `${sentWireName("sessionTokenPrefix")}${randomBytes(32).toString("base64url")}`;
    const checkedAt = pairing.memberCheckedAt ?? now;
    const record: SessionRecord = {
      id: randomUUID(),
      tokenHash: sha256(token),
      label: deviceLabel(input.label) || deviceLabel(pairing.label) || deviceLabel(input.fallbackLabel) || "Unnamed device",
      scopes: [...pairing.scopes],
      createdAt: now,
      lastSeenAt: now,
      expiresAt: pairing.member ? teamSessionExpiresAt(checkedAt, now + SESSION_TTL_MS) : now + Math.min(pairing.tokenTtlMs ?? SESSION_TTL_MS, SESSION_MAX_AGE_MS),
      ...(pairing.tokenTtlMs !== undefined ? { token: true as const } : {}),
      ...(pairing.browser ? { cookieOnly: true as const, ...(pairing.owner ? { owner: pairing.owner } : {}) } : {}),
      ...(pairing.member ? { email: pairing.member.email, teamRole: pairing.member.role, membershipAuthority: "team" as const } : {}),
      ...(pairing.member && pairing.memberCheckedAt !== undefined ? { memberCheckedAt: pairing.memberCheckedAt } : {}),
      ...(marksPairedDevice(pairing, input.cookie === true) ? { pairedDevice: true as const } : {}),
    };
    if (pairing.member && pairing.memberCheckedAt === undefined) this.memberChecked(pairing.member, now);
    this.sessions.push(record);
    this.lastSeenWrites.set(record.id, now);
    this.persist();
    for (const listener of this.onIssued) listener(record);
    const result: ExchangeResult = { ok: true, token, session: publicSession(record) };
    if (attemptId) this.replays.push({ codeHash: presented, attemptId, browser, result, expiresAt: now + EXCHANGE_REPLAY_MS });
    return result;
  }

  /** The Admin vouched for a member just now: the sessions their own codes opened (their phones) live on another hour.
   * One whose role changed since is left to end. */
  private memberChecked(member: TeamMember, now: number): void {
    for (const session of this.sessions) {
      if (session.memberCheckedAt === undefined || session.membershipAuthority !== "team" || session.email !== member.email || session.teamRole !== member.role || session.expiresAt <= now) continue;
      session.memberCheckedAt = now;
      session.expiresAt = Math.max(session.expiresAt, teamSessionExpiresAt(now, Math.min(now + SESSION_TTL_MS, session.createdAt + SESSION_MAX_AGE_MS)));
    }
  }

  /** The team members the roster check asks about: those with a session used within the last hour (never a script's token
   * or a move-in sign-in, which end as they were made to). At most `max` people, the soonest to end first. */
  membersToVouch(max: number): string[] {
    this.prune();
    const now = this.now(), soonest = new Map<string, number>();
    for (const session of this.sessions) {
      if (!this.vouchable(session, now)) continue;
      soonest.set(session.email!, Math.min(soonest.get(session.email!) ?? Infinity, session.expiresAt));
    }
    return [...soonest].sort((a, b) => a[1] - b[1]).slice(0, max).map(([email]) => email);
  }

  /** A team session the roster check may keep: live, used within the last hour, and not a token or a move-in sign-in. */
  private vouchable(session: SessionRecord, now: number): boolean {
    return session.membershipAuthority === "team" && Boolean(session.email) && !session.token && !session.moveIn
      && session.expiresAt > now && now - session.lastSeenAt <= TEAM_ACTIVE_MS;
  }

  /** The Admin's roster check found this member in the team at `role` just now. Their sessions at another role end (a role
   * change the Admin's own pairing didn't reach; never an upgrade). Each of their sessions at that role that was used within
   * the hour, phones included, ends no later than an hour after its last use: an idle one, left on another computer, still
   * ends on schedule however much the person uses another device. */
  vouchMember(email: string, role: TeamRole): void {
    const address = email.trim().toLowerCase(), now = this.now();
    this.revokeMember(address, role);
    let changed = false;
    for (const session of this.sessions) {
      if (session.email !== address || session.teamRole !== role || !this.vouchable(session, now)) continue;
      if (session.memberCheckedAt !== undefined) session.memberCheckedAt = now; else session.vouchedAt = now;
      const next = Math.min(teamSessionExpiresAt(now, Math.min(now + SESSION_TTL_MS, session.createdAt + SESSION_MAX_AGE_MS)), session.lastSeenAt + TEAM_ACTIVE_MS);
      if (next > session.expiresAt) { session.expiresAt = next; changed = true; }
    }
    if (changed) this.persist();
  }

  issue(input: { label: string; scopes: Scope[]; userId?: string; email?: string }): { token: string; session: PublicSession } {
    return this.issueAccount(input);
  }

  /** The one sign-in that moves `bot` in for this team member, as long-lived as their own team session. Only the caller's
   * own team session may ask for it (server/team-move-in.ts). */
  issueMoveIn(input: { label: string; email: string; teamRole: TeamRole; bot: string }): { token: string; session: PublicSession } {
    this.prune();
    const now = this.now();
    const token = `${sentWireName("sessionTokenPrefix")}${randomBytes(32).toString("base64url")}`;
    const record: SessionRecord = {
      id: randomUUID(), tokenHash: sha256(token), label: deviceLabel(input.label) || "Moving a bot in", scopes: ["admin", "client"],
      createdAt: now, lastSeenAt: now, expiresAt: teamSessionExpiresAt(now, now + SESSION_TTL_MS),
      email: input.email, teamRole: input.teamRole, membershipAuthority: "team", moveIn: input.bot,
    };
    this.sessions.push(record);
    this.lastSeenWrites.set(record.id, now);
    this.persist();
    for (const listener of this.onIssued) listener(record);
    return { token, session: publicSession(record) };
  }

  /** A sign-in for reading one finished backup export, so a new server can pull it. It ends at `expiresAt`, never renews,
   * reaches that export's download route only, and is never written to the sessions file: a restart ends it. */
  issueMoveOut(input: { exportId: string; expiresAt: number }): { token: string; session: PublicSession } {
    this.prune();
    const now = this.now();
    const token = `${sentWireName("sessionTokenPrefix")}${randomBytes(32).toString("base64url")}`;
    const record: SessionRecord = {
      id: randomUUID(), tokenHash: sha256(token), label: "Moving this server out", scopes: ["admin"],
      createdAt: now, lastSeenAt: now, expiresAt: Math.min(input.expiresAt, now + SESSION_TTL_MS), token: true, moveOut: input.exportId,
    };
    this.sessions.push(record);
    this.lastSeenWrites.set(record.id, now);
    for (const listener of this.onIssued) listener(record);
    return { token, session: publicSession(record) };
  }

  /** Ends every sign-in that reads backup export `exportId`. */
  revokeMoveOuts(exportId: string): number {
    const ended = this.sessions.filter((s) => s.moveOut === exportId);
    if (!ended.length) return 0;
    this.sessions = this.sessions.filter((s) => s.moveOut !== exportId);
    for (const s of ended) this.forget(s.id);
    return ended.length;
  }

  /** Ends every sign-in that moves `bot` in: the bot arrived. */
  revokeMoveIns(bot: string): number {
    const ended = this.sessions.filter((s) => s.moveIn === bot);
    if (!ended.length) return 0;
    this.sessions = this.sessions.filter((s) => s.moveIn !== bot);
    for (const s of ended) this.forget(s.id);
    this.persist();
    return ended.length;
  }

  /** Call only after consuming a verified, workspace-bound PKCE grant; no HTTP route accepts this marker as input. */
  issuePortal(input: { email: string; grant: string; scopes: Scope[] }): { token: string; session: PublicSession } {
    if (!/^[A-Za-z0-9_-]{43}$/.test(input.grant) || !input.email) throw new Error("A verified portal identity is required");
    return this.issueAccount({ label: "Hosted workspace", email: input.email, userId: `portal:${input.grant}`, scopes: input.scopes }, "portal");
  }

  private issueAccount(input: { label: string; scopes: Scope[]; userId?: string; email?: string }, membershipAuthority?: "portal"): { token: string; session: PublicSession } {
    this.refusePersonal(input.scopes);
    this.prune();
    const now = this.now();
    const token = `${sentWireName("sessionTokenPrefix")}${randomBytes(32).toString("base64url")}`;
    const record: SessionRecord = {
      id: randomUUID(),
      tokenHash: sha256(token),
      label: deviceLabel(input.label) || "Unnamed device",
      scopes: [...new Set(input.scopes)],
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + Math.min(SESSION_TTL_MS, SESSION_MAX_AGE_MS),
    };
    if (input.userId) record.userId = input.userId;
    if (input.email) record.email = input.email;
    if (membershipAuthority) record.membershipAuthority = membershipAuthority;
    this.sessions.push(record);
    this.lastSeenWrites.set(record.id, now);
    this.persist();
    for (const listener of this.onIssued) listener(record);
    return { token, session: publicSession(record) };
  }

  attemptAllowed(source: string): { ok: true } | { ok: false; retryAfterMs: number } {
    const lock = this.lockState(this.failures, source);
    return lock.locked ? { ok: false, retryAfterMs: lock.retryAfterMs } : { ok: true };
  }

  noteFailure(source: string): void {
    this.recordFailure(this.failures, LOCKOUT, source);
  }

  clearFailures(source: string): void {
    this.failures.delete(source);
  }

  /** The sign-in lists may have changed: the next recheckMembership() reads them. */
  membershipChanged(): void {
    this.membershipCheckedAt = -Infinity;
  }

  /** revalidateEmailSessions(), unless one ran within `recheckMs` and membershipChanged() has not been called since. */
  recheckMembership(): void {
    if (this.now() - this.membershipCheckedAt < (this.options.recheckMs ?? 0)) return;
    this.revalidateEmailSessions();
  }

  /** Email membership is live: losing any scope revokes the token and its streams; promotions never widen existing credentials. */
  revalidateEmailSessions(): void {
    if (this.closed) throw new Error("Session registry is closed.");
    this.membershipCheckedAt = this.now();
    // A team session's membership is the Admin's signed claim, checked at each pairing (cloud-team.ts), never the sign-in list.
    const eligible = this.sessions.filter(session => session.email !== undefined && session.membershipAuthority !== "team" && !(this.options.portalMembership && session.membershipAuthority === "portal"));
    if (!eligible.length) return;
    let resolveScopes = this.options.emailScopes;
    try {
      if (this.options.emailScopesSnapshot) resolveScopes = this.options.emailScopesSnapshot();
    } catch {
      resolveScopes = undefined; // Never fall back to stale membership after a failed snapshot.
    }
    const revoked = eligible.filter((session) => {
      try {
        const allowed = resolveScopes?.(session.email!);
        return !allowed || session.scopes.some((scope) => !allowed.includes(scope));
      } catch {
        return true; // missing or unreadable membership must fail closed
      }
    });
    if (!revoked.length) return;
    const ids = new Set(revoked.map((session) => session.id));
    this.sessions = this.sessions.filter((session) => !ids.has(session.id));
    for (const session of revoked) this.forget(session.id);
    try {
      this.persist();
    } catch {
      // Revocation holds in memory and streams close; the boot marker stops old bearers reviving after an unclean restart.
      console.error("Could not persist email session revocation.");
    }
  }

  authenticate(token: string | undefined): SessionRecord | null {
    if (!token) return null;
    this.recheckMembership();
    const hash = sha256(token);
    const now = this.now();
    const record = this.sessions.find((s) => sameDigest(s.tokenHash, hash));
    if (!record || record.expiresAt <= now || this.personal(record.scopes)) return null;
    const lastWrite = this.lastSeenWrites.get(record.id) ?? 0;
    if (now - lastWrite >= LAST_SEEN_WRITE_INTERVAL_MS) {
      record.lastSeenAt = now;
      this.lastSeenWrites.set(record.id, now);
      this.persist();
    }
    return record;
  }

  /** Call only after origin and scope checks pass; never revives an expired session. */
  renew(sessionId: string): boolean {
    this.recheckMembership();
    const record = this.sessions.find((s) => s.id === sessionId);
    const now = this.now();
    if (!record || record.expiresAt <= now || record.token) return false;
    if (record.expiresAt - now > SESSION_RENEW_WHEN_LEFT_MS) return false;
    const proposed = Math.min(now + SESSION_TTL_MS, record.createdAt + SESSION_MAX_AGE_MS);
    const next = record.membershipAuthority === "team" ? teamSessionExpiresAt(Math.max(record.memberCheckedAt ?? record.createdAt, record.vouchedAt ?? 0), proposed) : proposed;
    if (next <= record.expiresAt) return false;
    record.expiresAt = next;
    record.lastSeenAt = now;
    this.lastSeenWrites.set(record.id, now);
    this.persist();
    return true;
  }

  isLive(sessionId: string): boolean {
    this.prune();
    return this.sessions.some((s) => s.id === sessionId && !this.personal(s.scopes));
  }

  /** A live session by id: what a paired phone with no stream open may still be shown (server/phone-push.ts). */
  record(sessionId: string): SessionRecord | null {
    this.prune();
    return this.sessions.find((s) => s.id === sessionId && s.expiresAt > this.now() && !this.personal(s.scopes)) ?? null;
  }

  /** `personName` names each device's person (server/index.ts sessionPersonName), so the device list can lead with it. */
  list(personName?: (record: SessionRecord) => string): PublicSession[] {
    this.prune();
    return this.sessions.map((record) => publicSession(record, personName));
  }

  /** The stored digest of each live bearer session among `ids`: the phone relay derives a phone's keys from it. */
  bearerDigests(ids: ReadonlySet<string>): Array<{ id: string; tokenHash: string }> {
    this.prune();
    return this.sessions.filter((s) => ids.has(s.id) && !s.cookieOnly && !this.personal(s.scopes)).map((s) => ({ id: s.id, tokenHash: s.tokenHash }));
  }

  /** The credential digests of the newest open pairing windows a device may redeem (never a browser sign-in's). */
  pairingDigests(max: number): string[] {
    this.prune();
    return this.pairings.filter((p) => !p.browser).sort((a, b) => b.createdAt - a.createdAt).slice(0, max).map((p) => p.credentialHash);
  }

  /** The live sessions a Team Cloud member's own codes opened: their phones. Never an Admin-signed pairing (an app). */
  memberPhones(): PublicSession[] {
    this.prune();
    return this.sessions.filter((s) => s.membershipAuthority === "team" && s.memberCheckedAt !== undefined).map((record) => publicSession(record));
  }

  /** Every code a member made for a phone stops working, and every phone such a code opened signs out. Never an Admin-signed pairing (an app). */
  closeMemberPhones(): number {
    this.pairings = this.pairings.filter((pairing) => !(pairing.member && pairing.memberCheckedAt !== undefined));
    return this.memberPhones().filter((phone) => this.revoke(phone.id)).length;
  }

  /** The credentials of a person no longer in the team, for a day, by digest only (memory, never stored): their page can say
   * why it was signed out. */
  private readonly left = new Map<string, number>();
  private noteLeft(address: string): void {
    const now = this.now();
    for (const [hash, until] of this.left) if (until <= now) this.left.delete(hash);
    for (const session of this.sessions) {
      if (session.membershipAuthority === "team" && session.email?.toLowerCase() === address && this.left.size < 5_000) this.left.set(session.tokenHash, now + 86_400_000);
    }
  }
  /** Whether this credential's session ended because its person is no longer in the team. */
  leftTeam(token: string): boolean {
    const until = this.left.get(sha256(token));
    return until !== undefined && until > this.now();
  }

  /** Remote access turned off on a Team Cloud: every User's browser sign-in signs out. An Owner's and an Admin's stay. */
  closeMemberBrowsers(): number {
    this.prune();
    return this.sessions.filter((session) => session.membershipAuthority === "team" && session.cookieOnly && session.teamRole === "member").map((session) => session.id)
      .filter((id) => this.revoke(id)).length;
  }

  /** A person who left a Team Cloud: every session of theirs (app windows, phones) ends now, and no open code of theirs
   * can open another. With `keepRole` (the Admin vouched for them at that role), only those at another role end. Returns
   * how many sessions ended. */
  revokeMember(email: string, keepRole?: TeamRole): number {
    const address = email.trim().toLowerCase();
    if (keepRole === undefined) this.noteLeft(address);
    this.pairings = this.pairings.filter((pairing) => pairing.member?.email.toLowerCase() !== address || pairing.member.role === keepRole);
    const ended = this.sessions.filter((session) => session.membershipAuthority === "team" && session.email?.toLowerCase() === address && (keepRole === undefined || session.teamRole !== keepRole));
    for (const session of ended) this.revoke(session.id);
    return ended.length;
  }

  rename(id: string, label: string): "renamed" | "invalid" | "missing" {
    this.prune();
    const record = this.record(id);
    if (!record) return "missing";
    const next = deviceLabel(label);
    if (!next) return "invalid";
    const previous = record.label;
    record.label = next;
    try {
      this.persist();
    } catch (error) {
      record.label = previous;
      throw error;
    }
    if (previous !== next) for (const listener of this.onRenamed) listener({ id: record.id, before: previous, after: next });
    return "renamed";
  }

  revoke(id: string): boolean {
    const before = this.sessions.length;
    this.sessions = this.sessions.filter((s) => s.id !== id);
    if (this.sessions.length === before) return false;
    this.forget(id);
    this.persist();
    return true;
  }

  issueStreamTicket(sessionId: string): { ticket: string; expiresAt: number } {
    this.prune();
    const mine = [...this.tickets].filter(([, t]) => t.sessionId === sessionId).sort((a, b) => a[1].expiresAt - b[1].expiresAt);
    for (const [hash] of mine.slice(0, Math.max(0, mine.length - (MAX_STREAM_TICKETS_PER_SESSION - 1)))) this.tickets.delete(hash);
    const ticket = `seira_tick_${randomBytes(24).toString("base64url")}`;
    const expiresAt = this.now() + STREAM_TICKET_TTL_MS;
    this.tickets.set(sha256(ticket), { sessionId, expiresAt });
    return { ticket, expiresAt };
  }

  /** Whose a stream ticket is, without spending it. */
  ticketOwner(ticket: string): string | null {
    const entry = this.tickets.get(sha256(ticket));
    return entry && entry.expiresAt > this.now() ? entry.sessionId : null;
  }

  redeemStreamTicket(ticket: string): SessionRecord | null {
    this.prune();
    const hash = sha256(ticket);
    const entry = this.tickets.get(hash);
    if (!entry) return null;
    this.tickets.delete(hash);
    const now = this.now();
    const record = this.sessions.find((s) => s.id === entry.sessionId);
    return record && record.expiresAt > now && !this.personal(record.scopes) ? record : null;
  }
}
