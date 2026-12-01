import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import type { CloudTeamBridge, CloudTeamFailure, CloudTeamMemberRole, CloudTeamNextSeat, CloudTeamPeople, CloudTeamPlanStatus, CloudTeamPrice, CloudTeamRefusal, CloudTeamSeats } from "../../shared/cloud-team";

export function cloudTeamBridge(): CloudTeamBridge | undefined {
  return typeof window === "undefined" || window.ogb?.remoteClient?.active ? undefined : window.ogb?.cloudAccount?.team;
}

export const canManageTeam = (role: CloudTeamMemberRole | undefined): boolean => role === "owner" || role === "admin";

const STOPPED: readonly CloudTeamPlanStatus[] = ["stopped", "cancelled", "checkout", "checkout_expired"];
export const teamPlanRuns = (status: CloudTeamPlanStatus): boolean => !STOPPED.includes(status);

export function roleText(role: CloudTeamMemberRole): string {
  return t(role === "owner" ? "native.teamRole.owner" : role === "admin" ? "people.roleAdmin" : "people.roleMember");
}

const REASON: Record<CloudTeamRefusal, LocaleKey> = {
  invalid_email: "cloudTeam.reason.invalid_email",
  invalid_role: "cloudTeam.reason.other",
  not_allowed: "cloudTeam.reason.not_allowed",
  not_found: "cloudTeam.reason.other",
  plan_not_running: "cloudTeam.reason.plan_not_running",
  seat_limit: "cloudTeam.reason.seat_limit",
  already_member: "cloudTeam.reason.already_member",
  already_invited: "cloudTeam.reason.already_invited",
  cannot_remove_owner: "cloudTeam.reason.other",
  rate_limited: "cloudTeam.reason.rate_limited",
};

/** Why one address was left out of an invite, in a sentence. */
export const refusedReason = (code: CloudTeamRefusal | "failed"): string => t(code === "failed" ? "cloudTeam.reason.other" : REASON[code]);

const ERROR: Record<CloudTeamRefusal, LocaleKey> = {
  invalid_email: "cloudTeam.error.invalid_email",
  invalid_role: "cloudTeam.error.other",
  not_allowed: "cloudTeam.error.not_allowed",
  not_found: "cloudTeam.error.not_found",
  plan_not_running: "cloudTeam.error.plan_not_running",
  seat_limit: "cloudTeam.error.seat_limit",
  already_member: "cloudTeam.error.other",
  already_invited: "cloudTeam.error.other",
  cannot_remove_owner: "cloudTeam.error.cannot_remove_owner",
  rate_limited: "cloudTeam.error.rate_limited",
};

/** Why a whole request stopped, in a sentence the person can act on. */
export const failureText = (failure: CloudTeamFailure): string => t(failure.outcome === "refused" ? ERROR[failure.code] : "cloudTeam.error.unreachable");

export const seatsLeft = (seats: CloudTeamSeats): number => Math.max(0, seats.max - seats.used - seats.pending);

/** How many of `count` new people need a seat beyond the free seats the plan still holds. */
export function extraSeats(seats: CloudTeamSeats, count: number): number {
  return Math.max(0, count - Math.max(0, seats.included - seats.used - seats.pending));
}

/** The monthly price of the extra seats for a batch, or null when the Cloud gave no usable rate for one seat. */
export function extraSeatsMonthly(price: CloudTeamPrice, extra: number): number | null {
  return extra > 0 && Number.isFinite(price.extraSeatAmount) && price.extraSeatAmount > 0 ? price.extraSeatAmount * extra : null;
}

export function withAnswer(people: CloudTeamPeople, answer: { seats: CloudTeamSeats; nextSeat: CloudTeamNextSeat }): CloudTeamPeople {
  return { ...people, seats: answer.seats, nextSeat: answer.nextSeat };
}
