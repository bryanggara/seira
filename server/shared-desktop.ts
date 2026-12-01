// A desktop app whose owner turned on "Share this computer" runs every turn as the owner's own user,
// drives the owner's own Chrome, and keeps the owner's conversations. A person the owner invited without the admin scope
// is a member here: their turns ask before each tool and only the owner or an admin approves, they never see or drive the
// owner's browser, they see only the conversations they started, and they make no routine, workflow or room.
import type { AdminActionRow } from "./admin-activity.ts";
import { memberAudience } from "./audience.ts";
import type { ThreadAudiences } from "./bot-visibility.ts";
import { personKey } from "./person-key.ts";
import { serverLine } from "./server-lines.ts";

/** The audience of a conversation the owner opened here: no person's key looks like it. */
const OWNER_AUDIENCE = memberAudience("desktop-owner");

const OWNER_BROWSER = /^\/api\/bots\/[\w-]+\/(?:browser(?:\/|$)|sign-in-cards\/[\w-]+\/save-login$)/;
const AUTOMATION = /^\/api\/(?:routines|workflows|workflow-runs)(?:\/|$)|^\/api\/groups$/;
const BOT_PROFILE = /^\/api\/bots\/[\w-]+\/profile$/;
const BOT_DATA = /^\/api\/bots\/[\w-]+\/data(?:\/|$)/;
const TODOS = /^\/api\/(?:todos|board)(?:\/|$)/;
const BOT_ORDER = /^\/api\/bots\/order$/;
const VOICE = /^\/api\/tts\/(?:speak|prepare)$/;
const LIVE_CALL = /^\/api\/(?:live\/|call\/voice-preview$)/;
const CARD_GOES_ON = /^\/api\/bots\/[\w-]+\/(?:secret-cards\/[\w-]+\/(?:save|use|provide|provided|resume)|connector-cards\/[\w-]+\/(?:resume|authorize)|sign-in-cards\/[\w-]+\/done)$/;
const READS = new Set(["GET", "HEAD", "OPTIONS"]);

type Scoped = { kind: string; scopes: readonly string[] };

/** A signed-in session without the admin scope, while the owner shares this computer. A device paired without an address
 * counts too. */
export function sharedDesktopMember(shared: boolean, auth: Scoped): boolean {
  return shared && auth.kind === "session" && !auth.scopes.includes("admin");
}

/** Where Settings → People puts a desktop app: a server with a sign-in list while it is shared, else the app's own computer. */
export function desktopPeoplePlace(shared: boolean): "desktop" | "server" {
  return shared ? "server" : "desktop";
}

/** Security invariant: before the scope check, a member never reaches the owner's browser, a bot's Data or a voice call, makes
 * no routine, workflow, room or todo, changes no bot's name, instructions or place in the list, spends no spoken reply, and
 * moves no card on (a secret, a sign-in, a connection), which would carry on the owner's own turn. They may still decline one. */
export function memberRequestRefusal(member: boolean, method: string, path: string, language?: string): string | null {
  if (!member) return null;
  if (OWNER_BROWSER.test(path)) return serverLine(language, "server.sharedDesktop.browserRefusal");
  if (BOT_DATA.test(path)) return serverLine(language, "server.sharedDesktop.dataRefusal");
  if (LIVE_CALL.test(path)) return serverLine(language, "server.sharedDesktop.callRefusal");
  if (READS.has(method.toUpperCase())) return null;
  if (AUTOMATION.test(path)) return serverLine(language, "server.sharedDesktop.automationRefusal");
  if (BOT_PROFILE.test(path)) return serverLine(language, "server.sharedDesktop.settingsRefusal");
  if (TODOS.test(path)) return serverLine(language, "server.sharedDesktop.todoRefusal");
  if (BOT_ORDER.test(path)) return serverLine(language, "server.sharedDesktop.orderRefusal");
  if (VOICE.test(path)) return serverLine(language, "server.sharedDesktop.voiceRefusal");
  if (CARD_GOES_ON.test(path)) return serverLine(language, "server.sharedDesktop.cardRefusal");
  return null;
}

/** A member may decline a card or answer a question, never approve: engines settle a permission only on "allow". */
export function memberCardRefusal(member: boolean, behavior: string, language?: string): string | null {
  return member && behavior !== "deny" && behavior !== "answer" ? serverLine(language, "server.sharedDesktop.cardRefusal") : null;
}

/** How a member sees conversations: theirs when they started them, every other one as the owner's, and no room at all. A
 * member without an address cannot be told apart from another member, so they see none. */
export function memberAudiences(email: string | undefined, starter: (threadId: string) => string | undefined): ThreadAudiences {
  const address = email?.trim();
  return {
    of: (threadId) => {
      const person = starter(threadId);
      return person ? memberAudience(person) : OWNER_AUDIENCE;
    },
    person: address ? personKey({ id: "", email: address }) : null,
    routineHome: () => "desktop-owner",
    noRooms: true,
    ownChatsOnly: true,
    chatAtMost: true,
  };
}

export interface MemberTurnDeps {
  shared(): boolean;
  /** The person who opened the conversation (personKey); none for one the owner opened in the app. */
  starter(threadId: string): string | undefined;
  /** Each person with the admin scope: a live admin device, and each admin address on the sign-in list. */
  admins(): ReadonlySet<string>;
}

/** Whether a turn in this conversation is a member's: one a person without the admin scope opened. A person whose admin
 * device is gone counts as a member, so their conversation only asks more. */
export function createMemberTurns(deps: MemberTurnDeps) {
  /** Each member turn that still runs, by its generation, so it stays confined after sharing ends. */
  const held = new Map<string, string>();
  const memberKey = (person: string | undefined): boolean => person !== undefined && person !== "" && !deps.admins().has(person);
  const memberStarted = (threadId: string): string | undefined => {
    const person = deps.starter(threadId);
    return person && memberKey(person) ? person : undefined;
  };
  const memberNow = (threadId: string): boolean => deps.shared() && memberStarted(threadId) !== undefined;
  const driven = (threadId: string): boolean => held.has(threadId) || memberNow(threadId);
  /** Security invariant: the one decision for a turn's engine settings and every gate on its tools. A member's turn, or one
   * that starts `confined` (work a member's conversation handed it), holds its record until `end`, so `driven` stays true. */
  const begin = (threadId: string, generation: string, confined: boolean): boolean => {
    const member = confined || memberNow(threadId);
    if (member) held.set(threadId, generation); else held.delete(threadId);
    return member;
  };
  /** `generation` undefined: whatever turn holds the conversation. */
  const end = (threadId: string, generation?: string): void => {
    if (generation === undefined || held.get(threadId) === generation) held.delete(threadId);
  };
  /** The member whose conversation this is while shared, so their news and asks stay theirs; none for the owner's. */
  const memberOf = (threadId: string): string | undefined => (deps.shared() ? memberStarted(threadId) : undefined);
  /** What a member's turn may read from other conversations: only the ones the same person started. */
  const readable = (threadId: string) => (other: string): boolean => {
    if (!driven(threadId)) return true;
    const person = memberStarted(threadId);
    return person !== undefined && deps.starter(other) === person;
  };
  /** Whether a member opened this conversation, shared now or not: work from it never runs as the owner's. */
  const startedByMember = (threadId: string): boolean => memberStarted(threadId) !== undefined;
  return { driven, readable, memberOf, begin, end, memberKey, startedByMember };
}

/** Security invariant: work a member wrote, or that comes from a conversation a member opened, never runs on the owner's
 * own turns. A todo records who wrote it (`person`), so one written before this rule counts too. */
export function memberWrote(todo: { person?: { key?: string; viewer?: { kind: string } }; source?: { threadId: string }; threadId?: string },
  turns: Pick<ReturnType<typeof createMemberTurns>, "memberKey" | "startedByMember">): boolean {
  return todo.person?.viewer?.kind === "member" || turns.memberKey(todo.person?.key)
    || [todo.source?.threadId, todo.threadId].some((threadId) => threadId !== undefined && turns.startedByMember(threadId));
}

/** Security invariant: the only parts of a turn's instructions that a member's turn gets. They say who the bot is, what the
 * owner shares with members, how it replies and how to read who is speaking, and name nothing else of the owner's. Every
 * other part stays out, also a new one and the bot's own instructions. The owner's turn never gets what members get. */
const MEMBER_PROMPT_PARTS: ReadonlySet<string> = new Set(["persona", "member-instructions", "tool-bridge", "reply-style", "provenance", "reply-habits"]);
const MEMBER_ONLY_PARTS: ReadonlySet<string> = new Set(["member-instructions"]);
export function memberPartFilter(member: boolean): (part: { id: string }) => boolean {
  return (part) => (member ? MEMBER_PROMPT_PARTS.has(part.id) : !MEMBER_ONLY_PARTS.has(part.id));
}

/** Security invariant: a member's turn names the bot and gets only the instructions its owner shares with members, never
 * the bot's own instructions, title or description, which the owner wrote for their own turns. */
export function turnIdentity(member: boolean, bot: { name: string; soul?: string; memberInstructions?: string }, ownerPersona: string):
  { persona: string; soul: string; memberInstructions?: string } {
  if (!member) return { persona: ownerPersona, soul: bot.soul ?? "" };
  return { persona: `You are ${bot.name}, a bot in Seira.`, soul: "", memberInstructions: bot.memberInstructions ?? "" };
}

/** What a line with no chosen name is called: in a member's conversation never the owner's own name. */
export function defaultLineName(member: boolean, ownerName: string | undefined): string {
  return (!member && ownerName?.trim()) || "User";
}

/** What a member's turn finds in memory when it searches: nothing of the owner's or the team's. */
export function memberMemoryHits<T>(member: boolean, hits: readonly T[]): T[] {
  return member ? [] : [...hits];
}

/** Security invariant: how a bot reads (unread, pinned line, pinned, hidden, welcomed) is the owner's own state on a shared
 * desktop, also while the bot shows a conversation of the member's. A member's change to it is dropped from `body`, so
 * opening or reading a bot changes nothing of the owner's and shows no error. True when nothing is left to change. */
const READING_FIELDS: readonly string[] = ["unread", "pinnedMessageId", "pinned", "sidebarHidden", "welcomed"];
export function memberReadingPatch(member: boolean, body: Record<string, unknown>): boolean {
  if (!member) return false;
  for (const key of READING_FIELDS) delete body[key];
  return Object.keys(body).length === 0;
}

/** A member's turn leaves out what the owner of this computer set up for their own engine: their MCP servers and skills folder. */
export function memberTurnSettings<T extends { mcpFromUserConfig: boolean; userSkillsDir?: string }>(member: boolean, settings: T): T {
  if (!member) return settings;
  const kept: T = { ...settings, mcpFromUserConfig: false };
  delete kept.userSkillsDir;
  return kept;
}

/** The admin audit row for a sign-in while the owner shares this computer. */
export function sharedSignInRow(session: { id: string; email?: string; scopes: readonly string[]; label?: string }): Omit<AdminActionRow, "at"> {
  const label = session.label ?? session.email ?? session.id;
  return {
    category: "session", action: "session.sign-in",
    target: { kind: "session", id: session.id, name: session.email ?? label },
    after: { ...(session.email ? { email: session.email } : {}), scopes: [...session.scopes] },
    actor: { kind: "session", sessionId: session.id, label, ...(session.email ? { email: session.email } : {}) },
  };
}
