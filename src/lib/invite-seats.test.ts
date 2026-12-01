import { describe, expect, it } from "vitest";
import type { PeoplePlanStatus } from "../../shared/people-plan";
import { seatView } from "./invite-seats";

const plan = (over: Partial<PeoplePlanStatus> = {}): PeoplePlanStatus => ({ applies: true, plan: "free", people: 2, limit: 5, full: false, joined: [], key: null, upgradeUrl: "https://x.test", ...over });

describe("seatView", () => {
  it("has no seat without a plan or where the plan does not apply", () => {
    expect(seatView(null, 1)).toEqual({ kind: "none" });
    expect(seatView(plan({ applies: false }), 1)).toEqual({ kind: "none" });
  });
  it("includes the seat on Premium, with its end date", () => {
    expect(seatView(plan({ plan: "premium", key: { state: "active", source: "settings", endsOn: "2027-01-01" } }), 9)).toEqual({ kind: "included", plan: "premium", endsOn: "2027-01-01" });
    expect(seatView(plan({ plan: "premium", key: { state: "grace", source: "settings", endsOn: "2027-01-01" } }), 9)).toEqual({ kind: "included", plan: "premium" });
    expect(seatView(plan({ plan: "premium", key: null }), 1)).toEqual({ kind: "included", plan: "premium" });
  });
  it("includes the seat on an unlimited licence", () => {
    expect(seatView(plan({ plan: "unlimited" }), 20)).toEqual({ kind: "included", plan: "unlimited" });
  });
  it("offers a choice on Free and counts the seats left", () => {
    expect(seatView(plan(), 3)).toEqual({ kind: "choose", freeLeft: 3, limit: 5, freeFits: true, extra: 0 });
  });
  it("says Free does not fit and by how many", () => {
    expect(seatView(plan(), 5)).toEqual({ kind: "choose", freeLeft: 3, limit: 5, freeFits: false, extra: 2 });
  });
  it("never counts below zero seats left", () => {
    expect(seatView(plan({ people: 7, full: true }), 1)).toEqual({ kind: "choose", freeLeft: 0, limit: 5, freeFits: false, extra: 1 });
    expect(seatView(plan({ people: 5, full: true }), 0)).toEqual({ kind: "choose", freeLeft: 0, limit: 5, freeFits: true, extra: 0 });
  });
  it("offers the choice again when the Premium key has ended", () => {
    expect(seatView(plan({ plan: "premium", key: { state: "ended", source: "settings" } }), 1).kind).toBe("choose");
  });
});
