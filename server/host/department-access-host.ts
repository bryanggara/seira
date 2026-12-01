// What a member of a self-hosted server sees (department-access.ts): the departments and bots behind a sign-in entry,
// the walls that keep their bots from reaching out of it, and the refusals that follow.
import { entryMatches } from "../../shared/bot-access.ts";
import type { AccessGrant, DepartmentAccessView, GrantLevel } from "../../shared/department-access.ts";
import type { BotVisibility } from "../../shared/wire.ts";
import { botChangeRows, type AdminActionRow } from "../admin-activity.ts";
import { audienceWithin, MAX_VISIBILITY_PEOPLE, storedVisibility, viewerSees, type ResolvedGrant, type VisibleSet } from "../bot-visibility.ts";
import { accessEntry, MAX_GRANTED_BOTS, MAX_GRANTED_DEPARTMENTS, type DepartmentAccess, type StoredGrant } from "../department-access.ts";
import type { WallKind } from "../peer-roster.ts";
import type { RequestAuth } from "../request-auth.ts";

export interface DepartmentAccessHostDeps {
  access: DepartmentAccess;
  /** The departments' current names, General left out. */
  sections(): readonly string[];
  /** A department's stable id; throws when the department file cannot be read. */
  keyOf(name: string): string;
  ensureKey(name: string): string;
  /** A Team Cloud or a hosted workspace: people are managed elsewhere and no grant applies. */
  elsewhere(): boolean;
  visible(auth: RequestAuth): VisibleSet;
  forgetVisibility(): void;
  closeStreams(matches: (email: string) => boolean): void;
  /** Every bot of the server, with its department and who may see it. */
  bots(): readonly { id: string; name?: string; section?: string; visibility?: unknown }[];
  /** Sets a bot's audience in memory and saves it. It tells nobody: no frame, no broadcast, no closed stream. It can throw
   * after it changed the bot in memory. */
  setAudience(botId: string, visibility: BotVisibility): void;
  /** Tells every open stream and every member that these bots have a new audience. Called one time, after the change is saved. */
  announceAudiences(botIds: readonly string[]): void;
  /** Writes admin activity rows for the change that is running. */
  record(rows: Array<Omit<AdminActionRow, "at" | "actor">>): void;
}

export type DepartmentAccessResult = { ok: true } | { ok: false; status: number; error: string };

type Wallable = { id: string; section?: string; visibility?: unknown };

const NOT_AVAILABLE = "This is not available with limited access.";
const BLOCKED_PATHS = /^\/api\/(?:team-files(?:\/|$)|workspace-backup\/restore$)/;
const CHOOSE = "Choose at least one department or bot.";
const WHOLE_TEAM = "whole team";
const sectionKey = (section?: string): string => section?.trim() || "";
type Refusal = Extract<DepartmentAccessResult, { ok: false }>;
const refuse = (error: string): Refusal => ({ ok: false, status: 400, error });
const CANNOT_CHANGE: Refusal = { ok: false, status: 409, error: "Department access cannot be changed right now." };
const isLevel = (value: unknown): value is GrantLevel => value === "view" || value === "chat";
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

export function createDepartmentAccessHost(deps: DepartmentAccessHostDeps) {
  let walls: ReadonlySet<string> | null = null;
  let resolvedGrants: ReadonlyArray<{ entry: string; named: boolean; grant: ResolvedGrant }> | null = null;

  /** The current department names behind a stored grant's ids, with their levels. An id with no department left names nothing. */
  function resolve(grant: StoredGrant): ResolvedGrant {
    const levels = new Map(grant.departments.map((one) => [one.id, one.level]));
    const departments = new Map<string, GrantLevel>();
    const general = levels.get("");
    if (general) departments.set("", general);
    for (const name of deps.sections()) {
      const level = levels.get(deps.keyOf(name));
      if (level) departments.set(name, level);
    }
    return { departments, bots: new Map(grant.bots.map((one) => [one.id, one.level])) };
  }

  const nothing = (): ResolvedGrant => ({ departments: new Map(), bots: new Map() });

  function grantFor(email: string | undefined): ResolvedGrant | null {
    if (deps.elsewhere()) return null;
    if (deps.access.unreadable) return nothing();
    const stored = deps.access.forPerson(email);
    if (!stored) return null;
    try {
      return resolve(stored);
    } catch {
      return nothing();
    }
  }

  /** Whether department limits are set here: a member who cannot be named by address may be any limited person. An unreadable grant file counts as set. */
  function limited(): boolean {
    if (deps.elsewhere()) return false;
    if (deps.access.unreadable) return true;
    try {
      return Object.keys(deps.access.all()).length > 0;
    } catch {
      return true;
    }
  }

  /** A department that any grant names. Its bots reach only bots of their own department. */
  function walled(section: string): boolean {
    if (deps.elsewhere()) return false;
    if (deps.access.unreadable) return true;
    if (!walls) {
      try {
        walls = new Set(Object.values(deps.access.all()).flatMap((grant) => [...resolve(grant).departments.keys()]));
      } catch {
        return true;
      }
    }
    return walls.has(section.trim());
  }

  const names = (grant: ResolvedGrant, bot: Wallable): boolean => grant.departments.has(sectionKey(bot.section)) || grant.bots.has(bot.id);

  /** Whether at least one person under the entry may see the bot: an `@domain` entry counts each address of it. */
  function someoneSees(entry: string, grant: ResolvedGrant, bot: Wallable): boolean {
    if (!names(grant, bot)) return false;
    const stored = storedVisibility(bot.visibility);
    if (stored === "everyone") return true;
    if (stored === "admins") return false;
    return stored.people.some((person) => person === entry || entryMatches(person, entry) || entryMatches(entry, person));
  }

  /** Whether every person under the entry sees the bot. */
  function everyoneSees(entry: string, grant: ResolvedGrant, bot: Wallable): boolean {
    return names(grant, bot) && audienceWithin({ people: [entry] }, bot.visibility);
  }

  /** Security invariant: a bot that anyone with a bot grant may see reaches only bots that every person under that grant
   * sees too, so its words and results never carry to a bot one of them cannot read. Grants with no bot keep the
   * department wall alone. */
  function grantWalled(from: Wallable, target: Wallable): boolean {
    if (deps.elsewhere()) return false;
    if (deps.access.unreadable) return true;
    if (!resolvedGrants) {
      try {
        resolvedGrants = Object.entries(deps.access.all()).map(([entry, grant]) => ({ entry, named: grant.bots.length > 0, grant: resolve(grant) }));
      } catch {
        return true;
      }
    }
    return resolvedGrants.some((one) => one.named && someoneSees(one.entry, one.grant, from) && !everyoneSees(one.entry, one.grant, target));
  }

  /** Why a hand-off from one bot to another is walled, if it is (peer-roster.ts). Unreadable grants wall everything. */
  function wallBetween(from: Wallable, target: Wallable): WallKind | null {
    if (sectionKey(from.section) !== sectionKey(target.section) && walled(sectionKey(from.section))) return "department";
    return grantWalled(from, target) ? "grant" : null;
  }

  function changed(): void {
    walls = null;
    resolvedGrants = null;
    deps.forgetVisibility();
  }

  /** A department was renamed or deleted: grants follow the id, and a deleted department leaves every grant. */
  function departmentsChanged(): void {
    try {
      const live = new Set(["", ...deps.sections().map(deps.keyOf)]);
      deps.access.keepOnly((id) => live.has(id));
    } catch {
      // The department file cannot be read: keep the grants as they are, which only narrows access.
    }
    changed();
    deps.closeStreams((email) => deps.access.forPerson(email) !== null);
  }

  /** A bot was deleted: it leaves every grant, and the people whose grant named it read the change at once. */
  function botDeleted(botId: string): void {
    const affected = Object.entries(deps.access.all()).filter(([, grant]) => grant.bots.some((one) => one.id === botId)).map(([entry]) => entry);
    if (!deps.access.dropBot(botId)) return;
    changed();
    deps.closeStreams((email) => affected.some((entry) => entryMatches(entry, email)));
  }

  function grantView(stored: StoredGrant): AccessGrant {
    let departments: AccessGrant["departments"] = [];
    try {
      departments = [...resolve(stored).departments].map(([name, level]) => ({ name, level }));
    } catch {
      // The department file cannot be read: the grant lists no department, which only narrows access.
    }
    return { departments, bots: stored.bots.map((one) => ({ id: one.id, level: one.level })) };
  }

  function view(): DepartmentAccessView {
    const people: Record<string, AccessGrant> = {};
    if (!deps.elsewhere() && !deps.access.unreadable) {
      for (const [entry, stored] of Object.entries(deps.access.all())) people[entry] = grantView(stored);
    }
    return { available: !deps.elsewhere(), people, unreadable: deps.access.unreadable };
  }

  /** The body's grant, where the older `{ departments: [names] }` shape means level "chat". `null` removes the limit;
   * a string says why the body is refused. */
  function parseBody(record: Record<string, unknown>): AccessGrant | null | string {
    const key = "access" in record ? "access" : "departments" in record ? "departments" : null;
    if (key === null) return CHOOSE;
    const raw = record[key];
    if (raw === null) return null;
    const grant = key === "access" ? raw : { departments: Array.isArray(raw) ? raw.map((name) => ({ name, level: "chat" })) : raw, bots: [] };
    if (!isObject(grant)) return CHOOSE;
    const { departments = [], bots = [] } = grant;
    if (!Array.isArray(departments) || !Array.isArray(bots)) return CHOOSE;
    const items = [...departments, ...bots];
    if (items.some((one) => !isObject(one))) return CHOOSE;
    if (items.some((one) => !isLevel((one as { level?: unknown }).level))) return "Choose view or chat for each item.";
    if (departments.some((one) => typeof (one as { name?: unknown }).name !== "string") || bots.some((one) => typeof (one as { id?: unknown }).id !== "string")) return CHOOSE;
    return { departments: departments as AccessGrant["departments"], bots: bots as AccessGrant["bots"] };
  }

  /** The audience a bot needs so this entry can see it; null when it already does, "full" when it cannot take one more. */
  function admission(entry: string, bot: { visibility?: unknown }): BotVisibility | null | "full" {
    if (audienceWithin({ people: [entry] }, bot.visibility)) return null;
    const own = storedVisibility(bot.visibility);
    const people = typeof own === "string" ? [] : own.people;
    return people.length >= MAX_VISIBILITY_PEOPLE ? "full" : { people: [...people, entry] };
  }

  /** The audience a bot has without this entry, or null when the entry is not exactly one of its people. */
  function withoutEntry(entry: string, bot: { visibility?: unknown }): BotVisibility | null {
    const own = storedVisibility(bot.visibility);
    if (typeof own === "string" || !own.people.includes(entry)) return null;
    const people = own.people.filter((person) => person !== entry);
    return people.length ? { people } : "admins";
  }

  /** What one entry's change writes, worked out before anything is written. `before` is the bot's audience when the request began. */
  interface Planned {
    entry: string;
    previous: StoredGrant | undefined;
    stored: StoredGrant | null;
    audience: Array<{ id: string; visibility: BotVisibility; before: unknown }>;
  }
  type LiveBots = Map<string, { id: string; name?: string; section?: string; visibility?: unknown }>;

  /** Checks one entry's change and works out what it writes. Writes nothing. `live` holds the bots as the entries before
   * this one in the same request leave them, so two entries that join one bot add up. */
  function plan(entry: string, access: AccessGrant | null, admitBots: boolean, live: LiveBots): Planned | Refusal {
    const audience: Planned["audience"] = [];
    try {
      const previous = deps.access.all()[entry];
      let stored: StoredGrant | null = null;
      const kept = new Set(access ? access.bots.map((one) => one.id) : []);
      const admitted = new Set((previous?.admitted ?? []).filter((id) => kept.has(id)));
      if (access) {
        const names = new Set(access.departments.map((one) => one.name));
        if (names.size === 0 && kept.size === 0) return refuse(CHOOSE);
        if (names.size > MAX_GRANTED_DEPARTMENTS) return refuse("Choose fewer departments.");
        if (kept.size > MAX_GRANTED_BOTS) return refuse("Choose fewer bots.");
        const known = new Set(deps.sections());
        if ([...names].some((name) => name !== "" && !known.has(name))) return refuse("No such department.");
        if ([...kept].some((id) => !live.has(id))) return refuse("No such bot.");
        const joins: Array<{ id: string; visibility: BotVisibility; before: unknown }> = [];
        for (const id of kept) {
          const bot = live.get(id)!;
          const next = admission(entry, bot);
          if (next === "full") return refuse("That bot is shared with too many people already.");
          if (next) joins.push({ id, visibility: next, before: bot.visibility });
        }
        if (joins.length) {
          const list = joins.map((one) => live.get(one.id)?.name ?? one.id).join(", ");
          if (entry.startsWith("@")) return refuse(`To give access to ${list}, invite each person by their own address.`);
          if (!admitBots) return refuse(`Inviting adds this person to the people who can use ${list}. Confirm to continue.`);
        }
        for (const one of joins) admitted.add(one.id);
        audience.push(...joins);
        stored = {
          departments: access.departments.map((one) => ({ id: one.name === "" ? "" : deps.ensureKey(one.name), level: one.level })),
          bots: access.bots.map((one) => ({ id: one.id, level: one.level })),
          ...(admitted.size ? { admitted: [...admitted] } : {}),
        };
      }
      for (const id of previous?.admitted ?? []) {
        const bot = live.get(id);
        const next = !kept.has(id) && bot ? withoutEntry(entry, bot) : null;
        if (next) audience.push({ id, visibility: next, before: bot!.visibility });
      }
      // Entries after this one see the audience this one leaves.
      for (const one of audience) live.get(one.id)!.visibility = one.visibility;
      return { entry, previous, stored, audience };
    } catch {
      return CANNOT_CHANGE;
    }
  }

  /** Sets the audiences that the invites widen. Nobody is told here (see `announce`). `attempted` collects each bot BEFORE its
   * setter runs: the setter changes the bot in memory first and saves second, so a setter that throws can leave the bot changed. */
  function widen(planned: readonly Planned[], attempted: Set<string> = new Set()): void {
    for (const one of planned) {
      for (const bot of one.audience) {
        attempted.add(bot.id);
        deps.setAudience(bot.id, bot.visibility);
      }
    }
  }

  /** After the grants, the audiences and the sign-in lists are saved: the new audiences, the log, and the people whose access
   * just changed. All of it is only news of a change that is saved, so a failure here never undoes the change. */
  function announce(planned: readonly Planned[], live: LiveBots, audiences: ReadonlySet<string>): void {
    const rows: Array<Omit<AdminActionRow, "at" | "actor">> = [];
    for (const one of planned) {
      for (const bot of one.audience) rows.push(...botChangeRows({ id: bot.id, name: live.get(bot.id)?.name }, { visibility: bot.before }, { visibility: bot.visibility }, ["visibility"]));
      rows.push({
        category: "people", action: "people.update", target: { kind: "person", name: one.entry }, changed: ["access"],
        before: { access: one.previous ? grantView(one.previous) : WHOLE_TEAM }, after: { access: one.stored ? grantView(one.stored) : WHOLE_TEAM },
      });
    }
    changed();
    try {
      deps.announceAudiences([...audiences]);
    } catch {
      console.error("[department-access] Could not announce the new bot audiences.");
    }
    deps.closeStreams((email) => planned.some((one) => entryMatches(one.entry, email)));
    try {
      deps.record(rows);
    } catch {
      // The change is saved; a failed log write must not undo it.
    }
  }

  function change(body: unknown): DepartmentAccessResult {
    if (deps.elsewhere()) return { ok: false, status: 409, error: NOT_AVAILABLE };
    const record = isObject(body) ? body : {};
    const entry = accessEntry(record.entry);
    if (!entry) return refuse("Enter an email address or @domain.");
    const access = parseBody(record);
    if (typeof access === "string") return refuse(access);
    const live: LiveBots = new Map(deps.bots().map((bot) => [bot.id, { ...bot }]));
    const original = new Map(deps.bots().map((bot) => [bot.id, bot.visibility]));
    const planned = plan(entry, access, record.admitBots === true, live);
    if ("ok" in planned) return planned;
    return save([planned], live, original, () => deps.access.set(entry, planned.stored), () => {});
  }

  /** The steps that one change and one invite share: write the grants, widen the audiences quietly, run `commit`, and only then
   * announce. When a step after the grant write throws, `failedInvite` puts back what it can, so the answer is never `ok` for a change that did not last. */
  function save(planned: readonly Planned[], live: LiveBots, original: ReadonlyMap<string, unknown>, write: () => void, commit: () => void): DepartmentAccessResult {
    const before = planned.map((one): [string, StoredGrant | null] => [one.entry, one.previous ?? null]);
    try {
      write();
    } catch {
      return CANNOT_CHANGE;
    }
    const attempted = new Set<string>();
    try {
      widen(planned, attempted);
      commit();
    } catch {
      return failedInvite(planned, before, attempted, original);
    }
    announce(planned, live, attempted);
    return { ok: true };
  }

  /** Puts back what a failed change or invite did. Nobody was told about the new audiences: the setter is quiet and `announce` runs only
   * after the commit, so no member read the wider state and no frame needs to be taken back. When a bot's audience cannot be put back, the grants
   * stay as they are: a grant only limits what a person sees, so keeping it leaves nobody with more than the admin chose,
   * while putting the old grant back would give the whole team again next to a widened audience. The error says so. */
  function failedInvite(planned: readonly Planned[], before: Array<[string, StoredGrant | null]>, attempted: ReadonlySet<string>, original: ReadonlyMap<string, unknown>): DepartmentAccessResult {
    let audiencesBack = true;
    for (const id of attempted) {
      const wanted = storedVisibility(original.get(id));
      try {
        deps.setAudience(id, wanted);
      } catch {
        // A setter that threw may have changed memory and not the saved copy: count it as not put back.
        audiencesBack = false;
        console.error("[department-access] Could not put a bot's audience back after a failed invite.");
      }
      // A setter that returned must also have left the bot as it was.
      const now = deps.bots().find((bot) => bot.id === id);
      if (!now || JSON.stringify(storedVisibility(now.visibility)) !== JSON.stringify(wanted)) audiencesBack = false;
    }
    let grantsBack = true;
    if (audiencesBack && planned.length) {
      try {
        deps.access.setMany(before);
      } catch {
        grantsBack = false;
        console.error("[department-access] Could not put the access grants back after a failed invite.");
      }
    }
    changed();
    if (audiencesBack && grantsBack) return { ok: false, status: 500, error: "Nothing was saved. Try again." };
    // Part of the change may remain: the people it names read their access again when they connect.
    try {
      deps.closeStreams((email) => planned.some((one) => entryMatches(one.entry, email)));
    } catch {
      console.error("[department-access] Could not close the streams after a failed invite.");
    }
    return { ok: false, status: 500, error: "The invite failed and some of it may still be saved. Check the audience of each bot and the access of each person you invited, then try again." };
  }

  /** Gives each of `entries` the same grant (`access` null: the whole team) and runs `commit` in one unit: when any entry is
   * refused, or a write fails, nothing stays changed. The grants are written first and in one write, then the audiences
   * the invites widen (quietly), then `commit`; if one of the later steps throws, the earlier ones are put back (see `failedInvite`).
   * Only after `commit` are the new audiences announced, one time. A grant with no
   * sign-in entry lets nobody in, so that order never leaves anyone with more access than the admin chose. */
  function changeMany(input: { entries: readonly string[]; access?: unknown; admitBots?: unknown }, commit: () => void): DepartmentAccessResult {
    const access = input.access === undefined || input.access === null ? null : parseBody({ access: input.access });
    if (typeof access === "string") return refuse(access);
    if (deps.elsewhere() && access) return { ok: false, status: 409, error: NOT_AVAILABLE };
    const planned: Planned[] = [];
    const live: LiveBots = new Map(deps.bots().map((bot) => [bot.id, { ...bot }]));
    const original = new Map(deps.bots().map((bot) => [bot.id, bot.visibility]));
    if (!deps.elsewhere()) {
      for (const entry of input.entries) {
        const one = plan(entry, access, input.admitBots === true, live);
        if ("ok" in one) return one;
        // An entry with no grant to clear writes nothing.
        if (access || one.previous) planned.push(one);
      }
    }
    return save(planned, live, original, () => { if (planned.length) deps.access.setMany(planned.map((one): [string, StoredGrant | null] => [one.entry, one.stored])); }, commit);
  }

  /** Why a member limited to some departments or bots may not make this request, else null. */
  function refuses(auth: RequestAuth, path: string): string | null {
    if (auth.kind !== "session" || !BLOCKED_PATHS.test(path)) return null;
    return deps.visible(auth).limitedToDepartments ? NOT_AVAILABLE : null;
  }

  function sectionRefusal(auth: RequestAuth, section: unknown): string | null {
    return deps.visible(auth).departmentAllowed(section) ? null : "You do not have access to that department.";
  }

  const chatsWith = (grant: ResolvedGrant, bot: Wallable): boolean =>
    grant.bots.get(bot.id) === "chat" || grant.departments.get(sectionKey(bot.section)) === "chat";

  /** Whether every grant lets its people chat with the bot, and its audience admits them all: what a relay that names
   * nobody needs, since it may be any of them. */
  function everyGrantChats(bot: Wallable): boolean {
    if (deps.elsewhere()) return true;
    if (deps.access.unreadable) return false;
    try {
      return Object.entries(deps.access.all()).every(([entry, stored]) => chatsWith(resolve(stored), bot) && audienceWithin({ people: [entry] }, bot.visibility));
    } catch {
      return false;
    }
  }

  /** Security: a message that another app relays for a person whose access is limited needs what Seira itself needs from
   * that person: the bot in their access at "chat", and an audience that admits them. One that names nobody may be any
   * limited person, so it needs every grant to allow chat. Admins and people without limits pass. */
  function relayRefusal(bot: Wallable & { name: string }, email: string | undefined, admin: boolean): string | null {
    if (admin) return null;
    if (!email) return everyGrantChats(bot) ? null : `Someone outside the people added can't chat with ${bot.name} here.`;
    const grant = grantFor(email);
    if (!grant) return null;
    return chatsWith(grant, bot) && viewerSees({ kind: "member", email }, bot.visibility) ? null : `${email} can't chat with ${bot.name} here.`;
  }

  return { grantFor, limited, walled, wallBetween, view, change, changeMany, refuses, sectionRefusal, relayRefusal, departmentsChanged, botDeleted, changed };
}

export type DepartmentAccessHost = ReturnType<typeof createDepartmentAccessHost>;
