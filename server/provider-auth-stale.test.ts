import { describe, expect, it, vi } from "vitest";

import type { ProviderAuthenticationAcceptance, ProviderAuthenticationStart, ProviderAuthenticationStatus } from "./contracts.ts";
import { ProviderAuthSessions } from "./provider-auth-sessions.ts";

function fixture() {
  const waiting: ProviderAuthenticationStart = {
    phase: "waiting", flowId: "original", authorizationUrl: "https://auth.example/device", expiresAt: null,
  };
  const signedIn = vi.fn();
  const sessions = new ProviderAuthSessions({ signedIn });
  const instance = {
    instanceId: "engine", startAuthentication: vi.fn(async () => waiting),
    getAuthentication: vi.fn(async (): Promise<ProviderAuthenticationStatus> => waiting), completeAuthentication: vi.fn(async () => undefined),
    cancelAuthentication: vi.fn(async () => undefined), signOut: vi.fn(async () => undefined),
  };
  return { sessions, instance, waiting, signedIn };
}

describe("obsolete provider sign-in results", () => {
  it("keeps the cancelled status readable by the owner after cancellation finishes", async () => {
    const { sessions, instance, waiting, signedIn } = fixture();
    await sessions.start(instance, "owner");
    await sessions.cancel("engine", "owner", "original");
    instance.getAuthentication.mockResolvedValue({ ...waiting, phase: "cancelled", authorizationUrl: null });
    await expect(sessions.status("engine", "owner", "original")).resolves.toMatchObject({
      phase: "cancelled", authorizationUrl: null,
    });
    expect(signedIn).not.toHaveBeenCalled();
    expect(sessions.active).toBe(false);
    await expect(sessions.status("engine", "another-owner", "original")).rejects.toMatchObject({ status: 404 });
  });

  it.each(["cancel", "signOut"] as const)("does not announce a successful poll after %s", async (action) => {
    const { sessions, instance, waiting, signedIn } = fixture();
    await sessions.start(instance, "owner");
    let finish!: (value: ProviderAuthenticationStart) => void;
    instance.getAuthentication.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const poll = sessions.status("engine", "owner", "original");
    if (action === "cancel") await sessions.cancel("engine", "owner", "original");
    else await sessions.signOut(instance, "owner");
    finish({ ...waiting, phase: "succeeded" });
    await expect(poll).rejects.toMatchObject({ status: 404 });
    expect(signedIn).not.toHaveBeenCalled();
  });

  it("does not let a cancelled poll announce success after a replacement sign-in starts", async () => {
    const { sessions, instance, waiting, signedIn } = fixture();
    await sessions.start(instance, "owner");
    let finish!: (value: ProviderAuthenticationStart) => void;
    instance.getAuthentication.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const poll = sessions.status("engine", "owner", "original");
    await sessions.signOut(instance, "owner");
    instance.startAuthentication.mockResolvedValue({ ...waiting, flowId: "replacement" });
    await sessions.start(instance, "new-owner");
    finish({ ...waiting, phase: "succeeded" });
    await expect(poll).rejects.toMatchObject({ status: 404 });
    expect(signedIn).not.toHaveBeenCalled();
    expect(sessions.active).toBe(true);
    await expect(sessions.cancel("engine", "new-owner", "replacement")).resolves.toBeUndefined();
  });

  it.each([
    { provider: "with an acceptance hook, resumed under a new id", hook: true, resumedId: "resumed" },
    { provider: "without one, resumed under the same id", hook: false, resumedId: "original" },
  ])("does not accept a poll that was in flight when its owner resumed the sign-in: provider $provider", async ({ hook, resumedId }) => {
    const { sessions, instance, waiting, signedIn } = fixture();
    const accepted = vi.fn((): ProviderAuthenticationAcceptance => "accepted");
    const provider = hook ? { ...instance, authenticationAccepted: accepted } : instance;
    await sessions.start(provider, "owner");
    let finishPoll!: (value: ProviderAuthenticationStatus) => void;
    instance.getAuthentication.mockImplementationOnce(() => new Promise((resolve) => { finishPoll = resolve; }));
    const poll = sessions.status("engine", "owner", "original");
    let finishStart!: (value: ProviderAuthenticationStart) => void;
    instance.startAuthentication.mockImplementationOnce(() => new Promise((resolve) => { finishStart = resolve; }));
    const resumed = sessions.start(provider, "owner");

    finishPoll({ ...waiting, phase: "succeeded" });
    await expect(poll).rejects.toMatchObject({ status: 404 });
    expect(accepted).not.toHaveBeenCalled();
    expect(signedIn).not.toHaveBeenCalled();
    expect(sessions.active).toBe(true);
    await expect(sessions.start(provider, "another-owner")).rejects.toMatchObject({ status: 409 });

    finishStart({ ...waiting, flowId: resumedId });
    await expect(resumed).resolves.toMatchObject({ phase: "waiting", flowId: resumedId });
    instance.getAuthentication.mockResolvedValueOnce({ ...waiting, flowId: resumedId, phase: "succeeded" });
    await expect(sessions.status("engine", "owner", resumedId)).resolves.toMatchObject({ phase: "succeeded" });
    if (hook) expect(accepted).toHaveBeenCalledExactlyOnceWith(resumedId);
    expect(signedIn).toHaveBeenCalledExactlyOnceWith("engine");
  });

  it.each(["owner", "instance", "fleet"] as const)("does not announce a callback completion after revoking the %s", async (what) => {
    const { sessions, instance, signedIn } = fixture();
    await sessions.start(instance, "owner");
    let finish!: () => void;
    instance.completeAuthentication.mockImplementation(() => new Promise<undefined>((resolve) => { finish = () => resolve(undefined); }));
    const completing = sessions.complete("engine", "owner", "original", "https://localhost/callback?code=x");
    if (what === "owner") sessions.revokeOwner("owner");
    else if (what === "instance") sessions.clearInstance("engine");
    else sessions.clear();
    finish();
    await expect(completing).rejects.toMatchObject({ status: 404 });
    expect(signedIn).not.toHaveBeenCalled();
  });
});

describe("taking a provider's sign-in success", () => {
  const succeeded: ProviderAuthenticationStatus = { phase: "succeeded", flowId: "original", authorizationUrl: null, expiresAt: null };

  it("announces a polled success once, and reads it again without announcing it", async () => {
    const { sessions, instance, signedIn } = fixture();
    const accepted = vi.fn((): ProviderAuthenticationAcceptance => "accepted");
    const provider = { ...instance, authenticationAccepted: accepted };
    await sessions.start(provider, "owner");
    instance.getAuthentication.mockResolvedValue(succeeded);
    await expect(sessions.status("engine", "owner", "original")).resolves.toMatchObject({ phase: "succeeded" });
    accepted.mockReturnValue("already");
    await expect(sessions.status("engine", "owner", "original")).resolves.toMatchObject({ phase: "succeeded" });
    expect(accepted).toHaveBeenCalledTimes(2);
    expect(signedIn).toHaveBeenCalledExactlyOnceWith("engine");
  });

  it("reads a polled success the provider no longer holds as expired, and announces nothing", async () => {
    const { sessions, instance, signedIn } = fixture();
    const provider = { ...instance, authenticationAccepted: vi.fn((): ProviderAuthenticationAcceptance => "rejected") };
    await sessions.start(provider, "owner");
    instance.getAuthentication.mockResolvedValue(succeeded);
    await expect(sessions.status("engine", "owner", "original")).resolves.toMatchObject({ phase: "expired", message: expect.stringContaining("Start a new sign-in") });
    expect(signedIn).not.toHaveBeenCalled();
  });

  it("refuses a callback the provider no longer holds with 409, and the sign-in is over", async () => {
    const { sessions, instance, signedIn } = fixture();
    const provider = { ...instance, authenticationAccepted: vi.fn((): ProviderAuthenticationAcceptance => "rejected") };
    await sessions.start(provider, "owner");
    await expect(sessions.complete("engine", "owner", "original", "https://localhost/callback?code=x")).rejects.toMatchObject({ status: 409 });
    expect(signedIn).not.toHaveBeenCalled();
    expect(sessions.active).toBe(false);
    await expect(sessions.status("engine", "owner", "original")).rejects.toMatchObject({ status: 404 });
  });

  it("refuses a start that succeeded at once when the provider no longer holds it", async () => {
    const { sessions, instance, signedIn } = fixture();
    const accepted = vi.fn((): ProviderAuthenticationAcceptance => "rejected");
    instance.startAuthentication.mockResolvedValue({ phase: "succeeded", flowId: null, authorizationUrl: null, expiresAt: null });
    await expect(sessions.start({ ...instance, authenticationAccepted: accepted }, "owner")).rejects.toMatchObject({ status: 409 });
    expect(accepted).toHaveBeenCalledExactlyOnceWith(null);
    expect(signedIn).not.toHaveBeenCalled();
    expect(sessions.active).toBe(false);
    accepted.mockReturnValue("accepted");
    await expect(sessions.start({ ...instance, authenticationAccepted: accepted }, "owner")).resolves.toMatchObject({ phase: "succeeded" });
    expect(signedIn).toHaveBeenCalledExactlyOnceWith("engine");
  });
});

describe("a browser session that ends while the provider works", () => {
  type Step = "start" | "status" | "complete";
  async function heldUntilSessionEnds(step: Step, hook: boolean) {
    const { sessions, instance, waiting, signedIn } = fixture();
    const accepted = vi.fn((): ProviderAuthenticationAcceptance => "accepted");
    const provider = hook ? { ...instance, authenticationAccepted: accepted } : instance;
    let live = true;
    if (step !== "start") await sessions.start(provider, "owner");
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    if (step === "start") instance.startAuthentication.mockImplementationOnce(async () => { await held; return { ...waiting, phase: "succeeded", flowId: null }; });
    if (step === "status") instance.getAuthentication.mockImplementationOnce(async () => { await held; return { ...waiting, phase: "succeeded" }; });
    if (step === "complete") instance.completeAuthentication.mockImplementationOnce(async () => { await held; return undefined; });
    const pending = step === "start" ? sessions.start(provider, "owner", () => live)
      : step === "status" ? sessions.status("engine", "owner", "original", () => live)
      : sessions.complete("engine", "owner", "original", "https://localhost/callback?code=x", () => live);
    // No revocation notice arrives: the session's end is found when the provider answers.
    live = false;
    release();
    return { pending, sessions, instance, accepted, signedIn };
  }

  it.each([
    { step: "start", hook: true }, { step: "start", hook: false },
    { step: "status", hook: true }, { step: "complete", hook: true },
  ] as const)("refuses $step with 401 and cancels the provider's result before anything takes it (hook: $hook)", async ({ step, hook }) => {
    const { pending, sessions, instance, accepted, signedIn } = await heldUntilSessionEnds(step, hook);
    await expect(pending).rejects.toMatchObject({ status: 401 });
    expect(instance.cancelAuthentication).toHaveBeenCalledOnce();
    expect(accepted).not.toHaveBeenCalled();
    expect(signedIn).not.toHaveBeenCalled();
    expect(sessions.active).toBe(false);
    // Another browser may start now.
    instance.startAuthentication.mockResolvedValue({ phase: "waiting", flowId: "next", authorizationUrl: "https://auth.example/device", expiresAt: null });
    await expect(sessions.start(instance, "another-owner")).resolves.toMatchObject({ flowId: "next" });
  });

  it("takes the result when the session is still live", async () => {
    const { sessions, instance, signedIn } = fixture();
    const accepted = vi.fn((): ProviderAuthenticationAcceptance => "accepted");
    instance.startAuthentication.mockResolvedValue({ phase: "succeeded", flowId: null, authorizationUrl: null, expiresAt: null });
    await expect(sessions.start({ ...instance, authenticationAccepted: accepted }, "owner", () => true)).resolves.toMatchObject({ phase: "succeeded" });
    expect(accepted).toHaveBeenCalledOnce();
    expect(signedIn).toHaveBeenCalledOnce();
    expect(instance.cancelAuthentication).not.toHaveBeenCalled();
  });
});

describe("a browser session that already ended", () => {
  it.each(["start", "status", "complete"] as const)("never asks the provider to %s, and refuses with 401", async (step) => {
    const { sessions, instance, signedIn } = fixture();
    const accepted = vi.fn((): ProviderAuthenticationAcceptance => "accepted");
    const provider = { ...instance, authenticationAccepted: accepted };
    if (step !== "start") await sessions.start(provider, "owner");
    const ended = () => false;
    const pending = step === "start" ? sessions.start(provider, "owner", ended)
      : step === "status" ? sessions.status("engine", "owner", "original", ended)
      : sessions.complete("engine", "owner", "original", "https://localhost/callback?code=x", ended);
    await expect(pending).rejects.toMatchObject({ status: 401 });
    const asked = { start: instance.startAuthentication, status: instance.getAuthentication, complete: instance.completeAuthentication }[step];
    expect(asked).not.toHaveBeenCalled();
    expect(instance.startAuthentication).toHaveBeenCalledTimes(step === "start" ? 0 : 1);
    expect(instance.cancelAuthentication).toHaveBeenCalledTimes(step === "start" ? 0 : 1);
    expect(accepted).not.toHaveBeenCalled();
    expect(signedIn).not.toHaveBeenCalled();
    expect(sessions.active).toBe(false);
  });

  it("forwards the callback of a live session once and takes its result", async () => {
    const { sessions, instance, signedIn } = fixture();
    const accepted = vi.fn((): ProviderAuthenticationAcceptance => "accepted");
    await sessions.start({ ...instance, authenticationAccepted: accepted }, "owner");
    await sessions.complete("engine", "owner", "original", "https://localhost/callback?code=x", () => true);
    expect(instance.completeAuthentication).toHaveBeenCalledExactlyOnceWith("original", "https://localhost/callback?code=x");
    expect(accepted).toHaveBeenCalledExactlyOnceWith("original");
    expect(signedIn).toHaveBeenCalledExactlyOnceWith("engine");
    expect(instance.cancelAuthentication).not.toHaveBeenCalled();
  });

  it.each([
    { step: "status", found: "before the provider is asked" },
    { step: "status", found: "after the provider answers" },
    { step: "complete", found: "before the provider is asked" },
    { step: "complete", found: "after the provider answers" },
  ] as const)("cancels $step once when checking the session revokes it, found $found, and holds the sign-in until then", async ({ step, found }) => {
    const { sessions, instance, waiting, signedIn } = fixture();
    const accepted = vi.fn((): ProviderAuthenticationAcceptance => "accepted");
    const provider = { ...instance, authenticationAccepted: accepted };
    await sessions.start(provider, "owner");
    instance.getAuthentication.mockResolvedValue({ ...waiting, phase: "succeeded" });
    let finishCancel!: () => void;
    instance.cancelAuthentication.mockImplementationOnce(() => new Promise<undefined>((resolve) => { finishCancel = () => resolve(undefined); }));
    let checks = 0;
    // As the server's session store does: the check that finds the session expired revokes its sign-ins before it answers.
    const live = () => {
      if (found === "after the provider answers" && checks++ === 0) return true;
      sessions.revokeOwner("owner");
      return false;
    };
    const pending = step === "status" ? sessions.status("engine", "owner", "original", live)
      : sessions.complete("engine", "owner", "original", "https://localhost/callback?code=x", live);
    pending.catch(() => {});
    await vi.waitFor(() => expect(instance.cancelAuthentication).toHaveBeenCalled());
    expect(sessions.active).toBe(true);
    await expect(sessions.start(instance, "another-owner")).rejects.toMatchObject({ status: 409 });

    finishCancel();
    await expect(pending).rejects.toMatchObject({ status: 401 });
    expect(instance.cancelAuthentication).toHaveBeenCalledOnce();
    expect(step === "status" ? instance.getAuthentication : instance.completeAuthentication)
      .toHaveBeenCalledTimes(found === "before the provider is asked" ? 0 : 1);
    expect(accepted).not.toHaveBeenCalled();
    expect(signedIn).not.toHaveBeenCalled();
    expect(sessions.active).toBe(false);
    instance.startAuthentication.mockResolvedValue({ ...waiting, flowId: "next" });
    await expect(sessions.start(instance, "another-owner")).resolves.toMatchObject({ flowId: "next" });
  });
});
