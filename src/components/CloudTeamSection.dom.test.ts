// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CloudAccountState } from "../../electron/cloud-account.mjs";
import type { CloudTeamBridge, CloudTeamPeople } from "../../shared/cloud-team";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { CloudTeamSection } = await import("./CloudTeamSection");

const NOW = 1_800_000_000_000;
const seats = { included: 5, used: 3, pending: 1, max: 20 };
const nextSeat = { monthly: 50_000, prorated: 24_000, periodEnd: NOW + 15 * 86_400_000 };
const people = (over: Partial<CloudTeamPeople> = {}): CloudTeamPeople => ({
  teamId: "team-acme", planStatus: "active", payer: true, price: { currency: "IDR", interval: "month", amount: 250_000, extraSeatAmount: 50_000 }, seats, nextSeat,
  invites: [{ id: "inv-1", email: "waiting@acme.test", role: "member", invitedBy: "boss@acme.test", invitedAt: NOW, expiresAt: NOW + 1000 }],
  members: [
    { accountId: "acct-1", email: "boss@acme.test", role: "owner", joinedAt: NOW },
    { accountId: "acct-2", email: "ann@acme.test", role: "member", joinedAt: NOW },
    { accountId: "acct-3", email: "me@acme.test", role: "admin", joinedAt: NOW },
  ], ...over,
});
const account = (teams: unknown[]): CloudAccountState => ({ status: "connected", account: { id: "acct-3", email: "me@acme.test" }, teams } as unknown as CloudAccountState);
const acme = (role: string) => ({ id: "team-acme", name: "Acme", role, machine: null });

let host: HTMLDivElement, root: Root, bridge: { [K in keyof CloudTeamBridge]: ReturnType<typeof vi.fn> }, openExternal: ReturnType<typeof vi.fn>;
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const click = async (node: Element | null | undefined) => { await act(async () => { (node as HTMLElement).click(); }); await settle(); };
const show = async (state: CloudAccountState) => { await act(async () => { root.render(createElement(CloudTeamSection, { account: state })); }); await settle(); };
const text = () => document.body.textContent ?? "";
const dialog = () => document.body.querySelector<HTMLElement>("[data-team-invite-dialog]")!;
const button = (label: string) => [...document.body.querySelectorAll("button")].find((node) => node.textContent?.trim() === label || node.getAttribute("aria-label") === label)!;
const emailField = () => dialog().querySelector<HTMLInputElement>("input[dir=auto]")!;
const paste = (input: HTMLInputElement, value: string) => act(async () => {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { getData: () => value } });
  input.dispatchEvent(event);
});
const chips = () => [...dialog().querySelectorAll("[data-invite-chip]")].map((node) => [node.getAttribute("data-invite-chip"), node.querySelector("span")!.textContent, node.textContent]);
const send = () => click(dialog().querySelector("[data-team-invite-send]"));

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  bridge = { get: vi.fn(async () => ({ outcome: "ok", ...people() })), invite: vi.fn(), revoke: vi.fn(), remove: vi.fn() };
  openExternal = vi.fn(async () => {});
  (window as unknown as { ogb: unknown }).ogb = { cloudAccount: { team: bridge }, openExternal };
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete (window as unknown as { ogb?: unknown }).ogb;
});

describe("the team section", () => {
  it("shows an Owner or an Admin the people, the waiting invites, the seats and an invite button", async () => {
    await show(account([acme("admin")]));
    expect(bridge.get).toHaveBeenCalledWith("team-acme");
    expect(text()).toContain("boss@acme.test");
    expect(text()).toContain("ann@acme.test");
    expect(text()).toContain("waiting@acme.test");
    expect(text()).toContain("3 of 5 seats in use. Up to 20 people.");
    expect(text()).toContain("Your role: Admin");
    expect(button("Invite to Acme")).toBeTruthy();
    expect(document.querySelector("[data-team-member='boss@acme.test'] [data-team-remove]")).toBeNull();
    expect(document.querySelector("[data-team-member='me@acme.test'] [data-team-remove]")).toBeNull();
    expect(document.querySelector("[data-team-member='ann@acme.test'] [data-team-remove]")).not.toBeNull();
  });

  it("treats a team an older Cloud lists without a role as the Owner's", async () => {
    await show(account([{ id: "team-acme", name: "Acme", role: "owner", machine: null }]));
    expect(button("Invite to Acme")).toBeTruthy();
  });

  it("shows a plain member the team and the role only: no price, no invite, no request", async () => {
    await show(account([acme("member")]));
    expect(text()).toContain("You are in Acme. Your role: User.");
    expect(text()).not.toContain("Rp");
    expect(text()).not.toMatch(/seats/);
    expect(document.querySelector("[data-team-invite-open]")).toBeNull();
    expect(bridge.get).not.toHaveBeenCalled();
  });

  it("offers Start a team to an account with no team, which opens the team page on the website", async () => {
    await show(account([]));
    await click(button("Start a team"));
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(openExternal.mock.calls[0]![0]).toMatch(/\/pro\/buy\?plan=team/);
    expect(bridge.get).not.toHaveBeenCalled();
  });

  it("shows nothing while the account is not signed in", async () => {
    await show({ status: "signed-out" } as CloudAccountState);
    expect(host.textContent).toBe("");
  });

  it("says so and offers Try again when the people cannot be loaded", async () => {
    bridge.get.mockResolvedValueOnce({ outcome: "failed" });
    await show(account([acme("owner")]));
    expect(text()).toContain("could not be loaded");
    await click(button("Try again"));
    expect(text()).toContain("ann@acme.test");
  });

  it("turns the invite button off, with the reason, while the team's plan is not running", async () => {
    bridge.get.mockResolvedValue({ outcome: "ok", ...people({ planStatus: "stopped" }) });
    await show(account([acme("owner")]));
    expect((document.querySelector("[data-team-invite-open]") as HTMLButtonElement).disabled).toBe(true);
    expect(document.querySelector("[data-team-stopped]")!.textContent).toContain("not running");
  });

  it("cancels a waiting invite and removes a person after asking, and updates the list from the answer", async () => {
    const answer = { outcome: "ok", seats: { ...seats, used: 2 }, nextSeat: { ...nextSeat, monthly: 0 } };
    bridge.revoke.mockResolvedValue({ ...answer, seats: { ...seats, pending: 0 } });
    bridge.remove.mockResolvedValue(answer);
    await show(account([acme("owner")]));
    await click(button("Cancel the invite for waiting@acme.test"));
    expect(bridge.revoke).toHaveBeenCalledWith("team-acme", "inv-1");
    expect(text()).not.toContain("waiting@acme.test");
    await click(button("Remove ann@acme.test from the team"));
    expect(bridge.remove).not.toHaveBeenCalled();
    expect(text()).toContain("Remove ann@acme.test?");
    await click(document.querySelector("[data-team-remove-confirm]"));
    expect(bridge.remove).toHaveBeenCalledWith("team-acme", "acct-2");
    expect(text()).not.toContain("ann@acme.test");
    expect(text()).toContain("2 of 5 seats in use");
  });

  it("keeps the person when the Cloud refuses, says why in plain words and reads the list again", async () => {
    bridge.remove.mockResolvedValue({ outcome: "refused", code: "not_allowed" });
    await show(account([acme("admin")]));
    await click(button("Remove ann@acme.test from the team"));
    await click(document.querySelector("[data-team-remove-confirm]"));
    expect(document.querySelector("[data-team-error]")!.textContent).toContain("Only a Super admin or an Admin");
    expect(text()).toContain("ann@acme.test");
    expect(bridge.get).toHaveBeenCalledTimes(2);
  });
});

describe("the team invite dialog", () => {
  const open = async () => { await show(account([acme("owner")])); await click(button("Invite to Acme")); };

  it("marks invalid, duplicate, already-in-the-team and already-invited addresses and sends the new ones in one request", async () => {
    bridge.invite.mockResolvedValue({ outcome: "ok", invites: [
      { id: "i-9", email: "a@x.test", role: "member", invitedBy: "boss@acme.test", invitedAt: NOW, expiresAt: NOW + 1 },
      { id: "i-10", email: "b@x.test", role: "member", invitedBy: "boss@acme.test", invitedAt: NOW, expiresAt: NOW + 1 }],
    refused: [{ email: "c@x.test", error: "already_member" }], seats, nextSeat });
    await open();
    await paste(emailField(), "a@x.test, b@x.test A@x.test boss@acme.test waiting@acme.test @acme.test nope c@x.test");
    expect(chips().map(([state, value]) => `${state}:${value}`)).toEqual([
      "new:a@x.test", "new:b@x.test", "listed:boss@acme.test", "listed:waiting@acme.test", "invalid:@acme.test", "invalid:nope", "new:c@x.test"]);
    expect(chips()[2]![2]).toContain("Already in the team");
    expect(chips()[3]![2]).toContain("Already invited");
    expect((dialog().querySelector("[data-team-invite-send]") as HTMLButtonElement).disabled).toBe(true);
    expect(dialog().querySelector("[data-team-invite-reason]")!.textContent).toContain("2 addresses marked in red");
    await click(button("Remove @acme.test"));
    await click(button("Remove nope"));
    expect(button("Send 3 invites")).toBeTruthy();
    await click(button("Remove c@x.test"));
    await send();
    expect(bridge.invite).toHaveBeenCalledTimes(1);
    expect(bridge.invite).toHaveBeenCalledWith("team-acme", ["a@x.test", "b@x.test"], "member");
    expect(dialog().textContent).toContain("2 people invited");
    expect(dialog().querySelector("[data-team-invited]")!.textContent).toContain("a@x.test");
    expect(dialog().querySelector("[data-team-refused-email='c@x.test']")!.textContent).toContain("Already in the team.");
    expect(dialog().querySelector("[data-team-refused]")!.textContent).toContain("1 address was not invited");
  });

  it("sends the chosen role", async () => {
    bridge.invite.mockResolvedValue({ outcome: "ok", invites: [], refused: [], seats, nextSeat });
    await open();
    await paste(emailField(), "a@x.test");
    await click(dialog().querySelector("[data-team-invite-role=admin]"));
    await send();
    expect(bridge.invite).toHaveBeenCalledWith("team-acme", ["a@x.test"], "admin");
    expect(dialog().textContent).toContain("No one was invited");
  });

  const costNote = () => dialog().querySelector("[data-team-invite-cost]")?.textContent ?? null;

  it("shows the monthly cost of the extra seats when no free seat is left", async () => {
    bridge.get.mockResolvedValue({ outcome: "ok", ...people({ seats: { ...seats, used: 5, pending: 0 } }) });
    await open();
    expect(costNote()).toBeNull();
    await paste(emailField(), "a@x.test");
    expect(costNote()).toBe("One extra seat is needed. It adds Rp50.000 a month, plus a part of that for the days left until " + new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(new Date(nextSeat.periodEnd)) + ".");
    await paste(emailField(), "b@x.test c@x.test");
    expect(costNote()).toMatch(/^3 extra seats are needed. They add Rp150\.000 a month, plus a part of that/);
  });

  it("shows no cost while the free seats are enough, down to the last one", async () => {
    await open();
    await paste(emailField(), "a@x.test");
    expect(costNote()).toBeNull();
  });

  it("shows the cost when the batch crosses the free seats by one", async () => {
    await open();
    await paste(emailField(), "a@x.test b@x.test");
    expect(costNote()).toMatch(/^One extra seat is needed. It adds Rp50\.000 a month/);
  });

  it("counts every person past the free seats, even while the next seat is still free", async () => {
    bridge.get.mockResolvedValue({ outcome: "ok", ...people({ seats: { included: 5, used: 4, pending: 0, max: 20 }, nextSeat: { ...nextSeat, monthly: 0, prorated: 0 } }) });
    await open();
    await paste(emailField(), "a@x.test b@x.test c@x.test");
    expect(costNote()).toMatch(/^2 extra seats are needed. They add Rp100\.000 a month/);
  });

  it("warns that extra people cost money when the Cloud gives no rate for a seat", async () => {
    bridge.get.mockResolvedValue({ outcome: "ok", ...people({ price: { currency: "IDR", interval: "month", amount: 250_000, extraSeatAmount: 0 } }) });
    await open();
    await paste(emailField(), "a@x.test b@x.test c@x.test");
    expect(costNote()).toBe("2 of these people need a paid seat. A paid seat costs extra each month.");
    await click(button("Remove b@x.test"));
    await click(button("Remove c@x.test"));
    await paste(emailField(), "b@x.test");
    expect(costNote()).toBe("One of these people needs a paid seat. A paid seat costs extra each month.");
  });

  it("does not send more people than the team has room for", async () => {
    bridge.get.mockResolvedValue({ outcome: "ok", ...people({ seats: { included: 5, used: 18, pending: 1, max: 20 } }) });
    await open();
    await paste(emailField(), "a@x.test b@x.test");
    expect(dialog().querySelector("[data-team-invite-reason]")!.textContent).toBe("This team has room for 1 more person. Remove some addresses.");
    expect((dialog().querySelector("[data-team-invite-send]") as HTMLButtonElement).disabled).toBe(true);
  });

  it.each([
    [{ outcome: "refused", code: "seat_limit" }, "no room for this many people"],
    [{ outcome: "refused", code: "plan_not_running" }, "plan is not running"],
    [{ outcome: "refused", code: "rate_limited", interval: 30 }, "Too many invites just now"],
    [{ outcome: "failed" }, "could not be reached"],
  ])("keeps every address and says why in plain words when the Cloud answers %j", async (answer, words) => {
    bridge.invite.mockResolvedValue(answer);
    await open();
    await paste(emailField(), "a@x.test b@x.test");
    await send();
    expect(dialog().querySelector("[data-team-invite-error]")!.textContent).toContain(words);
    expect(dialog().querySelector("[data-team-invite-error]")!.textContent).not.toMatch(/seat_limit|plan_not_running|rate_limited|429|409/);
    expect(chips().map(([, value]) => value)).toEqual(["a@x.test", "b@x.test"]);
    expect((dialog().querySelector("[data-team-invite-send]") as HTMLButtonElement).disabled).toBe(false);
  });

  it("keeps every address when the call itself fails", async () => {
    bridge.invite.mockRejectedValue(new Error("gone"));
    await open();
    await paste(emailField(), "a@x.test");
    await send();
    expect(dialog().querySelector("[data-team-invite-error]")!.textContent).toContain("could not be reached");
    expect(chips().map(([, value]) => value)).toEqual(["a@x.test"]);
  });

  it("reads the people again when the result is closed", async () => {
    bridge.invite.mockResolvedValue({ outcome: "ok", invites: [], refused: [], seats, nextSeat });
    await open();
    await paste(emailField(), "a@x.test");
    await send();
    await click(button("Done"));
    expect(document.querySelector("[data-team-invite-dialog]")).toBeNull();
    expect(bridge.get).toHaveBeenCalledTimes(2);
  });
});
