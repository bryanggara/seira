// POST /api/people/invite: adds people to the sign-in lists and gives them their access in one unit.
// Why one request: the dialog used to save each grant on its own and then write whole sign-in lists from what it had loaded.
// A failure half-way left grants with no sign-in entries, and a second admin's change in the meantime was written over.
// Here the server does the work under the lock that every writer of the lists shares: it reads the saved lists now, adds
// the new entries to them, checks the free limit, and writes the grants and the lists together or not at all.
import type { SignInAllowList } from "../account-signin.ts";
import { withDataLock } from "../data-lock.ts";
import { accessEntry } from "../department-access.ts";
import type { DepartmentAccessHost } from "../host/department-access-host.ts";
import type { PeopleLimit } from "../people-limit.ts";
import { signInEnvRefusal } from "../sign-in-env.ts";
import { userError } from "../user-errors.ts";
import { MAX_INVITE_ENTRIES } from "../../shared/people-plan.ts";
import { PASS, type RouteHandler } from "./table.ts";

/** The same limits as the `signIn` section of config.json (server/config.ts), so a list that is too long is refused here and not at the write. */
const MAX_ADMINS = 500;
const MAX_MEMBERS = 5000;
const MAX_ENTRY_CHARS = 320;

export interface PeopleInviteRouteDeps {
  people: Pick<PeopleLimit, "listsChanging">;
  grants: Pick<DepartmentAccessHost, "changeMany">;
  dataDir: string;
  /** A Cloud home keeps its people elsewhere: no list is saved here. */
  cloudHome: boolean;
  /** The lists as config.json holds them now, as written (read again on each request, never cached). */
  lists(): { admins: string[]; members: string[] };
  /** Writes both lists to config.json and loads them again; throws when the write fails. */
  save(lists: { admins: string[]; members: string[] }): void;
  /** After a save: checks the signed-in sessions against the new lists and tells the open windows. */
  saved(): void;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function createPeopleInviteRoutes(deps: PeopleInviteRouteDeps): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== "/api/people/invite" || method !== "POST") return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Only an admin can invite people." });
    const body: unknown = await readBody(req);
    const record = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
    const role = record.role;
    if (role !== "admin" && role !== "member") return json(res, 400, { error: "Choose admin or member.", code: "invite_invalid" });
    const asked = record.entries;
    if (!Array.isArray(asked) || asked.length === 0) return json(res, 400, { error: "Enter at least one email address or @domain.", code: "invite_invalid" });
    if (asked.length > MAX_INVITE_ENTRIES) return json(res, 400, { error: `Invite at most ${MAX_INVITE_ENTRIES} people at a time.`, code: "invite_too_many" });
    const entries: string[] = [];
    for (const raw of asked) {
      const entry = typeof raw === "string" && raw.length <= MAX_ENTRY_CHARS ? accessEntry(raw) : null;
      if (!entry) return json(res, 400, { error: "Enter an email address or @domain.", code: "invite_invalid" });
      if (!entries.includes(entry)) entries.push(entry);
    }
    if (deps.cloudHome) return json(res, 403, { ...userError("serverError.cloud.personal"), code: "cloud_personal" });

    // Everything from here to the answer is synchronous, and the lock covers it for other processes (`seira access`).
    const outcome = withDataLock(deps.dataDir, (): { status: number; body: Record<string, unknown> } => {
      const now = deps.lists();
      // Someone added one of these addresses since the dialog opened: say so and change nothing, so no list or role is silently changed.
      if ([...now.admins, ...now.members].some((listed) => entries.some((entry) => same(entry, listed)))) {
        return { status: 409, body: { error: "The list of people changed while you were inviting. Close this and try again.", code: "lists_changed" } };
      }
      const next: SignInAllowList = role === "admin"
        ? { admins: [...now.admins, ...entries], members: now.members }
        : { admins: now.admins, members: [...now.members, ...entries] };
      if (next.admins.length > MAX_ADMINS || next.members.length > MAX_MEMBERS) {
        return { status: 400, body: { error: "The list of people is too long to add more.", code: "invite_too_many" } };
      }
      const pinned = signInEnvRefusal(next);
      if (pinned) return { status: 409, body: { error: pinned, code: "signin_env" } };
      const seats = deps.people.listsChanging(next);
      if ("refusal" in seats) return { status: 409, body: { ...userError("serverError.people.full", { limit: seats.refusal.limit }), code: "people_full" } };
      const result = deps.grants.changeMany({ entries, access: record.access, admitBots: record.admitBots }, () => deps.save(next));
      if (!result.ok) return { status: result.status, body: { error: result.error } };
      seats.saved();
      return { status: 200, body: { ok: true, entries } };
    });
    if (outcome.status === 200) deps.saved();
    return json(res, outcome.status, outcome.body);
  };
}
