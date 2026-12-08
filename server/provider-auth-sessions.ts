// An in-progress login belongs to the admin session that started it: never put its device code on global SSE.
import type { ProviderAuthenticationAcceptance, ProviderAuthenticationStart, ProviderInstance } from "./contracts.ts";
import { PublicError } from "./public-error.ts";

type LoginInstance = Pick<ProviderInstance, "instanceId" | "startAuthentication" | "getAuthentication" | "completeAuthentication" | "cancelAuthentication" | "authenticationAccepted" | "signOut">;
type Flow = {
  instance: LoginInstance;
  owner: string;
  flowId: string | null;
  expiresAt: number;
  busy: boolean;
  starting: boolean;
  revoked: boolean;
  revision: number;
  /** A revoked flow's only cancellation; the reservation holds until it settles. */
  cancelling: Promise<void> | null;
};

const failure = (message: string, status: number) => new PublicError(message, status);
/** Whether the browser session asking is still signed in to this server; always true for loopback. */
type Live = () => boolean;
const always: Live = () => true;
const EXPIRED = "This sign-in expired before it could finish. Start a new sign-in.";
const SESSION_ENDED = "Your session ended. Start a new sign-in.";
/** A provider without the hook reads every success as accepted, as before. */
const take = (instance: LoginInstance, flowId: string | null): ProviderAuthenticationAcceptance =>
  instance.authenticationAccepted ? instance.authenticationAccepted(flowId) : "accepted";

export class ProviderAuthSessions {
  private readonly flows = new Map<string, Flow>();
  /** A sign-in to this AI finished: whatever waited on it being signed out may use it again. */
  private readonly signedIn: (instanceId: string) => void;

  constructor(options: { signedIn?: (instanceId: string) => void } = {}) {
    this.signedIn = options.signedIn ?? (() => {});
  }

  /** A sign-in under way, until it expires: one whose provider call never returns stops counting then too. */
  get active(): boolean {
    return [...this.flows.values()].some((flow) => flow.expiresAt > Date.now() && (flow.busy || !flow.revoked));
  }

  async start(instance: LoginInstance, owner: string, live: Live = always): Promise<ProviderAuthenticationStart> {
    if (!instance.startAuthentication) throw failure("Account setup is unavailable for this provider.", 404);
    if (!live()) this.refuseSession(owner);
    const existing = this.flows.get(instance.instanceId);
    if (existing && (existing.busy || (existing.owner !== owner && existing.expiresAt > Date.now()))) {
      throw failure("A sign-in is already in progress. Finish or cancel it in the browser that started it, or wait for it to expire.", 409);
    }
    const resuming = existing && existing.owner === owner && existing.expiresAt > Date.now() && !existing.revoked;
    const flow: Flow = resuming ? existing : { instance, owner, flowId: null, expiresAt: Date.now() + 15 * 60_000, busy: false, starting: false, revoked: false, revision: 0, cancelling: null };
    flow.busy = true;
    flow.starting = true;
    // A resumed flow keeps its object and id: polls already in flight must not accept the result they read before it.
    flow.revision++;
    this.flows.set(instance.instanceId, flow);
    try {
      const result = await instance.startAuthentication();
      if (flow.revoked || this.flows.get(instance.instanceId) !== flow) {
        await this.cancelOnce(instance.instanceId, flow);
        throw failure("Sign-in cancelled because the session or provider changed.", 409);
      }
      // Revocation can arrive while the provider is obtaining a code; a session that ended takes nothing.
      if (!live()) await this.refuseEndedSession(instance.instanceId, flow);
      flow.flowId = result.flowId;
      const expiry = Date.parse(result.expiresAt ?? "");
      if (Number.isFinite(expiry)) flow.expiresAt = expiry;
      if (result.phase === "succeeded") {
        this.flows.delete(instance.instanceId);
        const taken = take(instance, result.flowId);
        if (taken === "rejected") throw failure(EXPIRED, 409);
        if (taken === "accepted") this.signedIn(instance.instanceId);
      }
      return result;
    } catch (error) {
      if ((!resuming || flow.revoked) && this.flows.get(instance.instanceId) === flow) this.flows.delete(instance.instanceId);
      throw error;
    } finally {
      if (!flow.cancelling) flow.busy = false;
      flow.starting = false;
    }
  }

  private owned(instanceId: string, owner: string, flowId: string): Flow {
    const flow = this.flows.get(instanceId);
    if (!flowId || !flow || flow.revoked || flow.owner !== owner || flow.flowId !== flowId) {
      throw failure("This sign-in is no longer available in this browser. Start a new sign-in.", 404);
    }
    if (flow.busy) throw failure("The sign-in is still being updated. Try again shortly.", 409);
    return flow;
  }

  async status(instanceId: string, owner: string, flowId: string, live: Live = always) {
    const flow = this.owned(instanceId, owner, flowId);
    if (!flow.instance.getAuthentication) throw failure("Sign-in status is unavailable for this provider.", 404);
    if (!live()) await this.refuseEndedSession(instanceId, flow);
    const revision = flow.revision;
    const status = await flow.instance.getAuthentication(flowId);
    if (flow.revoked || this.flows.get(instanceId) !== flow || flow.flowId !== flowId || flow.revision !== revision) throw failure("This sign-in session ended.", 404);
    if (!live()) await this.refuseEndedSession(instanceId, flow);
    if (status.phase !== "waiting" && status.phase !== "verifying") flow.expiresAt = 0;
    if (status.phase === "succeeded") {
      // Polling again reads the same success without announcing it twice.
      const taken = take(flow.instance, flowId);
      if (taken === "rejected") return { ...status, phase: "expired" as const, message: EXPIRED };
      if (taken === "accepted") this.signedIn(instanceId);
    }
    return status;
  }

  async complete(instanceId: string, owner: string, flowId: string, callbackUrl: string, live: Live = always) {
    const flow = this.owned(instanceId, owner, flowId);
    if (!flow.instance.completeAuthentication) throw failure("This provider does not use a callback URL.", 400);
    // Security: an ended session's callback never reaches the provider, which could store a credential before any refusal.
    if (!live()) await this.refuseEndedSession(instanceId, flow);
    flow.busy = true;
    try {
      await flow.instance.completeAuthentication(flowId, callbackUrl);
      if (flow.revoked || this.flows.get(instanceId) !== flow) throw failure("This sign-in session ended.", 404);
      if (!live()) await this.refuseEndedSession(instanceId, flow);
      this.flows.delete(instanceId);
      const taken = take(flow.instance, flowId);
      if (taken === "rejected") throw failure(EXPIRED, 409);
      if (taken === "accepted") this.signedIn(instanceId);
    } finally { if (!flow.cancelling) flow.busy = false; }
  }

  /** The browser session that owns this sign-in ended: what the provider holds for it is cancelled before anything takes
   * it, and the reservation holds until then so another browser cannot race into this auth home. */
  private async refuseEndedSession(instanceId: string, flow: Flow): Promise<never> {
    // Checking the session can revoke it, and that already started this flow's cancellation.
    await this.cancelOnce(instanceId, flow);
    return this.refuseSession(flow.owner);
  }

  private refuseSession(owner: string): never {
    this.revokeOwner(owner);
    throw failure(SESSION_ENDED, 401);
  }

  private cancelOnce(instanceId: string, flow: Flow): Promise<void> {
    flow.revoked = true;
    flow.busy = true;
    return flow.cancelling ??= Promise.resolve()
      .then(() => flow.instance.cancelAuthentication?.())
      .catch(() => {})
      .finally(() => { if (this.flows.get(instanceId) === flow) this.flows.delete(instanceId); });
  }

  async cancel(instanceId: string, owner: string, flowId: string) {
    const flow = this.owned(instanceId, owner, flowId);
    flow.busy = true;
    // Invalidate polls already in flight, but let a later poll read the provider's cancelled status.
    flow.revision++;
    try { await flow.instance.cancelAuthentication?.(); }
    finally { if (!flow.cancelling) flow.busy = false; flow.expiresAt = 0; }
  }

  /** Never pulls a login another admin is completing, and no one may start one while the credential is being removed. */
  async signOut(instance: LoginInstance, owner: string): Promise<void> {
    if (!instance.signOut) throw failure("Sign-out is unavailable for this provider.", 404);
    const existing = this.flows.get(instance.instanceId);
    if (existing && (existing.busy || (existing.owner !== owner && existing.expiresAt > Date.now() && !existing.revoked))) {
      throw failure("A sign-in is in progress. Finish or cancel it in the browser that started it, or wait for it to expire.", 409);
    }
    const flow: Flow = { instance, owner, flowId: null, expiresAt: Date.now() + 60_000, busy: true, starting: false, revoked: false, revision: 0, cancelling: null };
    this.flows.set(instance.instanceId, flow);
    try {
      if (existing) await existing.instance.cancelAuthentication?.();
      await instance.signOut();
    } finally {
      if (this.flows.get(instance.instanceId) === flow) this.flows.delete(instance.instanceId);
    }
  }

  revokeOwner(owner: string): void {
    for (const [id, flow] of this.flows) {
      if (flow.owner !== owner) continue;
      flow.revoked = true;
      // A pending start owns its eventual cancellation: keep the reservation so another browser cannot race into this auth home.
      if (flow.starting) continue;
      void this.cancelOnce(id, flow);
    }
  }

  clear(): void {
    for (const flow of this.flows.values()) flow.revoked = true;
    this.flows.clear();
  }

  clearInstance(instanceId: string): void {
    const flow = this.flows.get(instanceId);
    if (flow) flow.revoked = true;
    this.flows.delete(instanceId);
  }
}
