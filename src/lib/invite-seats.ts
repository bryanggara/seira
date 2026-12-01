import type { PeoplePlanStatus } from "../../shared/people-plan";

export type SeatView =
  | { kind: "none" }
  | { kind: "included"; plan: "premium" | "unlimited"; endsOn?: string }
  | { kind: "choose"; freeLeft: number; limit: number; freeFits: boolean; extra: number };

export function seatView(plan: PeoplePlanStatus | null, newAddresses: number): SeatView {
  if (!plan || !plan.applies) return { kind: "none" };
  if (plan.plan === "unlimited") return { kind: "included", plan: "unlimited" };
  if (plan.plan === "premium" && plan.key?.state !== "ended") {
    return { kind: "included", plan: "premium", ...(plan.key?.endsOn && plan.key.state !== "grace" ? { endsOn: plan.key.endsOn } : {}) };
  }
  const freeLeft = Math.max(0, plan.limit - plan.people);
  return { kind: "choose", freeLeft, limit: plan.limit, freeFits: newAddresses <= freeLeft, extra: Math.max(0, newAddresses - freeLeft) };
}
