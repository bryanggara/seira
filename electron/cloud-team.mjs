const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROLES = ["admin", "member"];
const MEMBER_ROLES = ["owner", "admin", "member"];
const PLAN_STATUSES = ["active", "due", "grace", "stopped", "cancelled", "checkout", "checkout_expired"];
const REFUSALS = ["invalid_email", "invalid_role", "not_allowed", "not_found", "plan_not_running", "seat_limit", "already_member", "already_invited", "cannot_remove_owner", "rate_limited"];
export const MAX_EMAILS = 50;
export const EMAIL_MAX = 254;

const record = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000;
const time = value => Number.isSafeInteger(value) && value > 0;
// oxlint-disable-next-line no-control-regex
const text = (value, max) => typeof value === "string" && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);

function seats(input) {
  if (!record(input) || !["included", "used", "pending", "max"].every(key => count(input[key]))) return null;
  return { included: input.included, used: input.used, pending: input.pending, max: input.max };
}
function nextSeat(input) {
  if (!record(input) || !count(input.monthly) || !count(input.prorated) || !time(input.periodEnd)) return null;
  return { monthly: input.monthly, prorated: input.prorated, periodEnd: input.periodEnd };
}
function invite(input) {
  if (!record(input) || !text(input.id, 128) || !text(input.email, EMAIL_MAX) || !ROLES.includes(input.role) || !text(input.invitedBy, EMAIL_MAX) || !time(input.invitedAt) || !time(input.expiresAt)) return null;
  return { id: input.id, email: input.email, role: input.role, invitedBy: input.invitedBy, invitedAt: input.invitedAt, expiresAt: input.expiresAt };
}
function member(input) {
  if (!record(input) || !text(input.accountId, 128) || !text(input.email, EMAIL_MAX) || !MEMBER_ROLES.includes(input.role) || !time(input.joinedAt)) return null;
  return { accountId: input.accountId, email: input.email, role: input.role, joinedAt: input.joinedAt };
}
const list = (input, read, max) => Array.isArray(input) && input.length <= max ? input.map(read) : null;

export function parsePeople(input, teamId) {
  if (!record(input) || input.cloudContractVersion !== 1 || input.teamId !== teamId || !PLAN_STATUSES.includes(input.planStatus) || typeof input.payer !== "boolean") return null;
  const price = input.price, seat = seats(input.seats), next = nextSeat(input.nextSeat), invites = list(input.invites, invite, 5_000), members = list(input.members, member, 5_000);
  if (!record(price) || price.currency !== "IDR" || price.interval !== "month" || !count(price.amount) || !count(price.extraSeatAmount) || !seat || !next || !invites || !members || invites.includes(null) || members.includes(null)) return null;
  return { teamId, planStatus: input.planStatus, payer: input.payer, price: { currency: "IDR", interval: "month", amount: price.amount, extraSeatAmount: price.extraSeatAmount }, seats: seat, nextSeat: next, invites, members };
}
export function parseInvited(input) {
  if (!record(input) || input.cloudContractVersion !== 1) return null;
  const invites = list(input.invites, invite, MAX_EMAILS), seat = seats(input.seats), next = nextSeat(input.nextSeat);
  const refused = list(input.refused ?? [], item => record(item) && text(item.email, EMAIL_MAX) ? { email: item.email, error: REFUSALS.includes(item.error) ? item.error : "failed" } : null, MAX_EMAILS);
  if (!invites || invites.includes(null) || !refused || refused.includes(null) || !seat || !next) return null;
  return { invites, refused, seats: seat, nextSeat: next };
}
export function parseChanged(input) {
  const seat = record(input) && input.cloudContractVersion === 1 ? seats(input.seats) : null, next = record(input) ? nextSeat(input.nextSeat) : null;
  return seat && next ? { seats: seat, nextSeat: next } : null;
}

/** Only an address that looks like one goes out, once each, in lower case; null when the list is not 1 to 50 usable addresses. */
export function cleanEmails(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > MAX_EMAILS) return null;
  const seen = new Set();
  for (const item of input) {
    if (typeof item !== "string") return null;
    const email = item.trim().toLowerCase();
    if (email.length > EMAIL_MAX || !EMAIL.test(email)) return null;
    seen.add(email);
  }
  return [...seen];
}

/**
 * The people of a team whose Owner or Admin is signed in here. The token never leaves `account.signedRequest`; the team must be
 * one the verified session lists with a role that may manage it (a missing role is the Owner's, as an older Cloud sends it).
 * @param {{ state(): any, signedRequest(path: string, init: { method: string, body?: unknown }): Promise<any>, refresh(): Promise<any> }} account
 */
export function createCloudTeam({ account }) {
  const manageable = teamId => {
    if (typeof teamId !== "string" || !ID.test(teamId)) return false;
    const current = account.state();
    const team = current.status === "connected" ? current.teams?.find(entry => entry.id === teamId) : null;
    return team !== null && team !== undefined && ["owner", "admin"].includes(team.role);
  };
  async function call(path, init, parse) {
    let result;
    try { result = await account.signedRequest(path, init); }
    catch (error) {
      if ([401, 403].includes(error?.status) && error.code === "invalid_token") { void account.refresh().catch(() => {}); return { outcome: "failed" }; }
      if (!error?.opaque && REFUSALS.includes(error?.code)) return { outcome: "refused", code: error.code, ...(error.code === "rate_limited" && Number.isSafeInteger(error.interval) && error.interval > 0 ? { interval: Math.min(error.interval, 86_400) } : {}) };
      return { outcome: "failed" };
    }
    const parsed = parse(result);
    return parsed ? { outcome: "ok", ...parsed } : { outcome: "failed" };
  }
  const base = teamId => `teams/${encodeURIComponent(teamId)}`;
  const denied = { outcome: "refused", code: "not_allowed" };
  return {
    get: async teamId => (manageable(teamId) ? call(`${base(teamId)}/invites`, { method: "GET" }, result => parsePeople(result, teamId)) : denied),
    async invite(teamId, emails, role) {
      if (!manageable(teamId)) return denied;
      const clean = cleanEmails(emails);
      if (!clean) return { outcome: "refused", code: "invalid_email" };
      if (!ROLES.includes(role)) return { outcome: "refused", code: "invalid_role" };
      return call(`${base(teamId)}/invites`, { method: "POST", body: { emails: clean, role } }, parseInvited);
    },
    async revoke(teamId, inviteId) {
      if (!manageable(teamId)) return denied;
      if (typeof inviteId !== "string" || !ID.test(inviteId)) return { outcome: "refused", code: "not_found" };
      return call(`${base(teamId)}/invites/${encodeURIComponent(inviteId)}`, { method: "DELETE" }, parseChanged);
    },
    async remove(teamId, accountId) {
      if (!manageable(teamId)) return denied;
      if (typeof accountId !== "string" || !ID.test(accountId)) return { outcome: "refused", code: "not_found" };
      return call(`${base(teamId)}/members/${encodeURIComponent(accountId)}`, { method: "DELETE" }, parseChanged);
    },
  };
}
