export type CloudTeamPlanStatus = "active" | "due" | "grace" | "stopped" | "cancelled" | "checkout" | "checkout_expired";
export type CloudTeamInviteRole = "admin" | "member";
export type CloudTeamMemberRole = "owner" | "admin" | "member";

export const CLOUD_TEAM_MAX_EMAILS = 50;
export const CLOUD_TEAM_EMAIL_MAX = 254;

export const CLOUD_TEAM_REFUSALS = [
  "invalid_email", "invalid_role", "not_allowed", "not_found", "plan_not_running", "seat_limit",
  "already_member", "already_invited", "cannot_remove_owner", "rate_limited",
] as const;
export type CloudTeamRefusal = (typeof CLOUD_TEAM_REFUSALS)[number];

/** Money is whole rupiah. Times are milliseconds. */
export interface CloudTeamSeats { included: number; used: number; pending: number; max: number }
export interface CloudTeamNextSeat { monthly: number; prorated: number; periodEnd: number }
export interface CloudTeamPrice { currency: "IDR"; interval: "month"; amount: number; extraSeatAmount: number }
export interface CloudTeamInvite { id: string; email: string; role: CloudTeamInviteRole; invitedBy: string; invitedAt: number; expiresAt: number }
export interface CloudTeamMember { accountId: string; email: string; role: CloudTeamMemberRole; joinedAt: number }

export interface CloudTeamPeople {
  teamId: string;
  planStatus: CloudTeamPlanStatus;
  payer: boolean;
  price: CloudTeamPrice;
  seats: CloudTeamSeats;
  nextSeat: CloudTeamNextSeat;
  invites: CloudTeamInvite[];
  members: CloudTeamMember[];
}

export interface CloudTeamRefused { email: string; error: CloudTeamRefusal | "failed" }

/** `refused` carries the Cloud's own reason. `failed`: no usable answer, nothing changed. `interval`: seconds to wait, with `rate_limited`. */
export type CloudTeamFailure = { outcome: "refused"; code: CloudTeamRefusal; interval?: number } | { outcome: "failed" };

export type CloudTeamPeopleResult = ({ outcome: "ok" } & CloudTeamPeople) | CloudTeamFailure;
export type CloudTeamInviteResult = ({ outcome: "ok"; invites: CloudTeamInvite[]; refused: CloudTeamRefused[]; seats: CloudTeamSeats; nextSeat: CloudTeamNextSeat }) | CloudTeamFailure;
export type CloudTeamChangeResult = ({ outcome: "ok"; seats: CloudTeamSeats; nextSeat: CloudTeamNextSeat }) | CloudTeamFailure;

export interface CloudTeamBridge {
  get(teamId: string): Promise<CloudTeamPeopleResult>;
  invite(teamId: string, emails: string[], role: CloudTeamInviteRole): Promise<CloudTeamInviteResult>;
  revoke(teamId: string, inviteId: string): Promise<CloudTeamChangeResult>;
  remove(teamId: string, accountId: string): Promise<CloudTeamChangeResult>;
}
