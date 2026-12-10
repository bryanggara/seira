import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import type { RhythmView } from "../../shared/briefing.ts";
import { writeFileAtomic } from "../atomic.ts";
import type { Message } from "../store.ts";
import { oneOwner, ownServerOwner, ownServerSession, type OwnServerFacts } from "../own-home.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { Routine } from "../routines.ts";
import { createBriefingRoutes } from "../routes/briefing.ts";
import { createRhythmRoutes } from "../routes/rhythm.ts";
import { MORNING_WAKE_EARLY_MS, type Brief } from "./brief.ts";
import { createBriefingDeck, type DeckDeps } from "./briefing-deck.ts";
import { morningClock } from "./morning-time.ts";
import { createOwnerRhythm } from "./owner-rhythm.ts";
import { RHYTHM_OFF, rhythmAnswer, rhythmLine } from "./rhythm-words.ts";
import { linePersonKey } from "./thread-person.ts";

const MAINTAIN_MS = 60 * 60_000;
export const OWNER_THREADS_FILE = "owner-threads.json";
const MAX_OWNER_THREADS = 2000;
const MAX_THREAD_ID_LENGTH = 200;
const ownerThreadsSchema = z.object({ version: z.literal(1), threads: z.array(z.string().min(1).max(MAX_THREAD_ID_LENGTH)).max(MAX_OWNER_THREADS) }).refine((file) => new Set(file.threads).size === file.threads.length);

const MAX_OWNER_FILE_BYTES = 512 * 1024;

/** The file may be read only by its own user: a private regular file that the trusted data-directory owner made. */
export const trustedOwnerFile = (stat: { isFile(): boolean; mode: number; uid: number; size: number }, uid: number | undefined = process.getuid?.(), windows = process.platform === "win32"): boolean =>
  stat.isFile() && stat.size <= MAX_OWNER_FILE_BYTES && (windows || ((stat.mode & 0o077) === 0 && (uid === undefined || stat.uid === uid)));

/** The saved ids, or an empty set for a link, a pipe, a file others can read or that another user owns, a file over the size limit, a wrong shape, or any read failure. */
export const readOwnedThreads = (path: string): string[] => {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    if (!trustedOwnerFile(fstatSync(fd))) return [];
    const buffer = Buffer.alloc(MAX_OWNER_FILE_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = readSync(fd, buffer, length, buffer.length - length, null);
      if (read === 0) break;
      length += read;
    }
    if (length > MAX_OWNER_FILE_BYTES) return [];
    const parsed = ownerThreadsSchema.safeParse(JSON.parse(buffer.toString("utf8", 0, length)));
    return parsed.success ? parsed.data.threads : [];
  } catch {
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
};

export interface BriefingPlace {
  hosted: boolean;
  team: boolean;
  /** A Cloud home of any kind. */
  cloud: boolean;
  personalCloud: boolean;
  admins: readonly string[];
}

/** Security invariant: members sign in with "client" only and a script token is never an owner, so others who sign in
 * neither become this owner nor change who it is. */
const serverOwnerFacts = (admins: readonly string[]): OwnServerFacts => ({ managed: false, shared: false, admins });

/** The place has one owner whose rhythm is kept: their own server with at most one admin, named by address, or their
 * personal Cloud. Members and script tokens may sign in there too; only the owner's own use is recorded. */
export const ownerPlace = (place: BriefingPlace): boolean =>
  !place.hosted && !place.team && (place.cloud ? place.personalCloud : oneOwner(serverOwnerFacts(place.admins)));

/** The owner of a server of their own, read live from the sign-in list's admins. */
export const serverOwner = (admins: () => readonly string[]) => ({
  auth: (auth: RequestAuth): auth is Extract<RequestAuth, { kind: "session" }> => ownServerOwner(serverOwnerFacts(admins()), auth),
  session: (session: { email?: string; scopes: readonly string[]; token?: true }): boolean => ownServerSession(serverOwnerFacts(admins()), session),
});

export interface ConversationFences {
  botApi(threadId: string): boolean;
  outsideDriven(threadId: string): boolean;
  outsideStaysHere(threadId: string): boolean;
  /** A read-and-draft run. */
  confined(threadId: string): boolean;
  guestDriven(threadId: string): boolean;
  /** Someone besides the owner started the conversation or wrote in it. */
  othersWrote(threadId: string): boolean;
  cloud: boolean;
  cloudOwnerOnly(threadId: string): boolean;
}

/** A conversation of the owner's own that nobody else and no automation drives. Any fence that says yes makes it not the owner's. */
export const ownerConversation = (fences: ConversationFences) => (threadId: string): boolean =>
  !fences.botApi(threadId) && !fences.outsideDriven(threadId) && !fences.outsideStaysHere(threadId) && !fences.confined(threadId)
  && !fences.guestDriven(threadId) && !fences.othersWrote(threadId) && (!fences.cloud || fences.cloudOwnerOnly(threadId));

/** A conversation the bot API made never learns and never gets the rhythm, whether or not its key acts as the owner. */
export const apiMade = (store: { botByThread(id: string): { id: string } | null | undefined; taskByThread(botId: string, threadId: string): { botApi?: boolean } | undefined }) => (threadId: string): boolean => {
  const bot = store.botByThread(threadId);
  return Boolean(bot && store.taskByThread(bot.id, threadId)?.botApi === true);
};

/** A conversation anyone besides the owner started or wrote in, a member or a script token, is never the owner's. */
export const othersInThread = (messages: readonly Message[], starter: string | undefined, owners: ReadonlySet<string>): boolean => {
  if (starter !== undefined && !owners.has(starter)) return true;
  return messages.some((message) => {
    const key = linePersonKey(message);
    return key !== undefined && !owners.has(key);
  });
};

export interface OwnerRules {
  /** The server runs under the desktop app, so a loopback request is the person at the app. */
  desktopManaged: boolean;
  hosted: boolean;
  cloud: boolean;
  personalCloud: boolean;
  cloudOwner(auth: RequestAuth): boolean;
  own(auth: RequestAuth): auth is Extract<RequestAuth, { kind: "session" }>;
}

/** The request is the proven owner of the place: the loopback of a desktop-managed server, a personal Cloud's owner session, or a paired owner device. A headless loopback, a service loopback and a script token never are. */
export const ownerAuth = (auth: RequestAuth, rules: OwnerRules): boolean => {
  if (auth.kind === "loopback") return auth.trust !== "service" && rules.desktopManaged && !rules.cloud && !rules.hosted;
  if (auth.kind !== "session" || auth.session.token) return false;
  return rules.cloud ? rules.personalCloud && rules.cloudOwner(auth) : rules.own(auth);
};

export interface BriefingHostDeps {
  dataDir: string;
  now?: () => number;
  /** The file writer of both stores; the atomic one by default. */
  writeFile?: (path: string, data: string, options: { mode: number }) => void;
  /** Runs `fn` every `ms`; a timer that does not keep the process alive by default. */
  every?: (fn: () => void, ms: number) => void;
  /** False on a Team Cloud and a hosted workspace. */
  available(): boolean;
  /** True only for the proven owner of the place, never for another admin. */
  isOwner(auth: RequestAuth): boolean;
  /** The fence check only: no other person and no automation drives the conversation. The host adds the proof that the owner wrote in it. */
  ownerThread(threadId: string): boolean;
  /** The brief, once it exists: it is made after this. */
  brief(): Brief;
  routines(): { listRoutines(): Routine[] } | null;
  botName: DeckDeps["botName"];
  mainThread: DeckDeps["mainThread"];
  threadBusy: DeckDeps["threadBusy"];
  startTurn: DeckDeps["startTurn"];
}

export function createBriefingHost(deps: BriefingHostDeps) {
  const now = deps.now ?? Date.now;
  const ownedFile = join(deps.dataDir, OWNER_THREADS_FILE);
  let owned = new Set<string>(readOwnedThreads(ownedFile));
  /** Moves `threadId` to the newest place and drops the oldest over the limit. The live set changes only after the save works. */
  const addOwned = (threadId: string): boolean => {
    if ([...owned].at(-1) === threadId) return true;
    const next = new Set(owned);
    next.delete(threadId);
    next.add(threadId);
    while (next.size > MAX_OWNER_THREADS) next.delete(next.values().next().value!);
    try {
      (deps.writeFile ?? writeFileAtomic)(ownedFile, `${JSON.stringify({ version: 1, threads: [...next] })}\n`, { mode: 0o600 });
    } catch (error) {
      console.warn(`briefing: could not save ${ownedFile}: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
    owned = next;
    return true;
  };
  const rhythm = createOwnerRhythm({ dataDir: deps.dataDir, now, timeZone: () => deps.brief().timeZone(), enabled: deps.available, ...(deps.writeFile ? { writeFile: deps.writeFile } : {}) });
  const morning = (day?: string): { clock: string; basis: "rhythm" | "default" } | undefined => (deps.available() ? morningClock(rhythm.learning() ? rhythm.view() : null, day ?? rhythm.today()) : undefined);
  const morningAt = (): number | undefined => {
    const wake = deps.brief().nextWakeAt();
    return wake === null ? undefined : wake + MORNING_WAKE_EARLY_MS;
  };
  const deck = createBriefingDeck({
    dataDir: deps.dataDir, now, ...(deps.writeFile ? { writeFile: deps.writeFile } : {}), brief: { deckSource: () => deps.brief().deckSource(), dismissEmail: (id) => deps.brief().dismissEmail(id), restoreEmail: (id) => deps.brief().restoreEmail(id), draftRecords: (id) => deps.brief().draftRecords(id) },
    rhythm, routines: () => deps.routines()?.listRoutines() ?? [], ownerThread: deps.ownerThread,
    botName: deps.botName, mainThread: deps.mainThread, threadBusy: deps.threadBusy, startTurn: deps.startTurn, morningAt,
  });
  let line: { day: string; text: string } | undefined;
  const forget = (): boolean => {
    const saved = rhythm.forget();
    line = undefined;
    const cleared = deck.clearSuggestion();
    return saved && cleared;
  };
  const setLearning = (on: boolean): boolean => {
    const saved = rhythm.setLearning(on);
    if (on) return saved;
    line = undefined;
    deck.clearSuggestion();
    return saved;
  };
  const maintain = (): void => {
    rhythm.maintain();
    if (!rhythm.firsts().length) deck.clearSuggestion();
    deck.flush();
  };
  const every = deps.every ?? ((fn: () => void, ms: number): void => { setInterval(fn, ms).unref(); });
  return {
    rhythm, deck, forget, setLearning,
    /** Keeps the 60 days now and every hour, so the limit holds while the owner is away. Called once the brief exists. */
    start(): void {
      maintain();
      every(maintain, MAINTAIN_MS);
    },
    routes: [
      createBriefingRoutes({ isOwner: deps.isOwner, available: deps.available, deck }),
      createRhythmRoutes({ isOwner: deps.isOwner, rhythm: { view: rhythm.view, forget, restore: rhythm.restore, restorable: rhythm.restorable, setLearning }, morning: (): RhythmView["morning"] => {
        const at = morningAt(), basis = morning()?.basis;
        return at !== undefined && basis ? { at, basis } : undefined;
      } }),
    ],
    /** "HH:MM" of the morning brief for the rhythm day `day` (today by default) in the person's zone, or undefined where there is none. */
    morningClock: (day?: string): string | undefined => morning(day)?.clock,
    isOwner: deps.isOwner,
    /** True for a conversation that passes the fences and that the proven owner wrote in or accepted a card in: the one test for the prompt line, the tool, the count of sent messages and the target of a card. No proof means not the owner's. */
    ownerThread: (threadId: string): boolean => deps.ownerThread(threadId) && owned.has(threadId),
    /** True when the request may teach the rhythm: the proven owner of the place. The caller adds the source test and passes the answer with the send. */
    ownerAdmits: (auth: RequestAuth): boolean => deps.available() && deps.isOwner(auth),
    /** Counts `count` committed messages of the proven owner in a conversation that passes the fences, and records the proof for the conversation. One sample is an owner's message whose turn the server starts: a direct start, a steered row or a row drained from the queue. A message that never starts a turn (passed to a teammate, a failed admission, a row restored after a restart) is a lost sample, and a recovery, retry or replay of the same turn adds none. The save may fail: the count stays and the proof stays off. While learning is off it records neither. A failure here only logs: the turn must still start. */
    ownerMessage(botId: string, threadId: string, at: number, count = 1): void {
      try {
        if (!deps.available() || !rhythm.learning() || !deps.ownerThread(threadId)) return;
        addOwned(threadId);
        for (let i = 0; i < count; i += 1) rhythm.sent(botId, at);
      } catch (error) {
        console.warn(`briefing: the owner message was not counted: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    /** The one line of a bot's prompt: empty while the rhythm is learned, the same all of a local day. */
    promptLine(): string {
      if (!deps.available() || !rhythm.learning()) return "";
      const day = rhythm.today();
      if (line?.day !== day || !line.text) line = { day, text: rhythmLine(rhythm.summary()) };
      return line.text && rhythm.ready() ? line.text : "";
    },
    /** The person_rhythm tool's answer; null where there is no rhythm. */
    toolText: (): string | null => (!deps.available() ? null : rhythm.learning() ? rhythmAnswer(rhythm.summary()) : RHYTHM_OFF),
  };
}

/** Options for a turn that starts again on a row already counted: the owner count stays at the first start. */
export const replayOptions = <T extends object>(opts: T): T => ({ ...opts, ownerRows: undefined });

export type BriefingHost = ReturnType<typeof createBriefingHost>;
