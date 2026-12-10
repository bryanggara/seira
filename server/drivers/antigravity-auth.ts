// One Google sign-in at a time for an Antigravity account, run by the runtime's own `authenticate`.
//
// Adapted from pingdotgg/t3code@b9bc03869e, MIT License, Copyright (c) 2026
// T3 Tools Inc. (full text in third_party/t3-code/LICENSE); modified:
//   - apps/server/src/provider/AntigravityAuth.ts:33-47, 117-141, 231-250,
//     321-333, 434-480 (the sign-in's phases, its fixed failure lines, expiry,
//     and one accepted redirect per sign-in), on promises instead of fibers;
//     the link is returned by `start` and the redirect can go through a
//     relay into a boxed runtime.
import { randomUUID } from "node:crypto";

import { botBox } from "../bot-box/box.ts";
import type { BoxRelay } from "../bot-box/relay.ts";
import type { ProviderAuthenticationAcceptance, ProviderAuthenticationStart, ProviderAuthenticationStatus } from "../contracts.ts";
import {
  AntigravityAcpClient,
  STARTUP_TIMEOUT_MS,
  antigravitySignInsStopped,
  forwardAntigravityCallback,
  holdAntigravitySignIn,
  parseAntigravityAuthorizationUrl,
  releaseAntigravitySignIn,
  validateAntigravityCallbackUrl,
  watchAntigravitySignInRuntime,
  type AntigravityProfile,
} from "./antigravity-acp.ts";
import type { AntigravityRuntime } from "./antigravity-runtime.ts";

const AUTH_TIMEOUT_MS = 5 * 60_000;
/** How long a start waits for an earlier sign-in runtime on the profile to exit before it answers that it cannot begin yet. */
const SIGN_IN_STOP_WAIT_MS = 15_000;

const EXPIRED = "Google sign-in expired. Start sign-in again.";
const CANCELLED = "Google sign-in was cancelled.";
const FAILED = "Google sign-in failed. Start sign-in again.";
const NOT_APPROVED = "Google sign-in was not approved. Start sign-in again.";
const NOT_ELIGIBLE = "Google requires an eligible Antigravity subscription for this account.";
const NOT_DELIVERED = "Could not deliver the sign-in response. If Google already finished in your browser, wait a moment. Otherwise send it again.";
const ALREADY_SENT = "The sign-in response was already sent. Wait for Google to finish.";

class SignInExpired extends Error {}

/** Only these fixed lines reach the person: the runtime's own words can carry an authorization code. */
function failureLine(error: unknown): { phase: "failed" | "expired"; message: string } {
  if (error instanceof SignInExpired) return { phase: "expired", message: EXPIRED };
  const words = error instanceof Error ? error.message : "";
  if (words.includes("SUBSCRIPTION_REQUIRED")) return { phase: "failed", message: NOT_ELIGIBLE };
  if (/access_denied|denied access|cancelled/iu.test(words)) return { phase: "failed", message: NOT_APPROVED };
  return { phase: "failed", message: FAILED };
}

interface AuthFlow {
  id: string;
  client: AntigravityAcpClient;
  relay: BoxRelay | null;
  /** Rejects with one of the fixed lines. */
  completed: Promise<void>;
  pending: { redirectUri: string; state: string };
  expiresAt: number;
  /** The runtime's listener takes one response: a second would be read as another sign-in's. Cleared when a
   * delivery fails, which the listener having closed after the browser's own redirect also looks like. */
  callbackSent: boolean;
}

export class AntigravityAuthController {
  private flow: AuthFlow | null = null;
  private ended: ProviderAuthenticationStatus | null = null;
  /** The runtime's success for this sign-in (`flowId` null for one it finished at once) that the browser session which
   * started it has not taken yet, until when it may, the runtime that signed in, and the key it holds the profile by.
   * Cancelling or starting again drops it. */
  private unaccepted: { flowId: string | null; expiresAt: number; runtime: AntigravityRuntime; key: object } | null = null;
  /** The sign-in the browser session took last, so reading it again changes nothing. Starting again drops it. */
  private taken: { flowId: string | null } | null = null;
  /** Security: the sign-in begun last, held until the browser session takes it or can no longer take it. */
  private held: { tokenPath: string; key: object } | null = null;
  /** Moves on with every cancel, and so with every start: a start that finds it moved was cancelled or replaced. */
  private attempt = 0;
  private stopStarting: (() => void) | null = null;
  /** The runtime finished signing in. That alone does not make the account signed in: the browser has to take it. */
  private readonly onSignedIn: () => void;
  private readonly stopWaitMs: number;

  constructor(onSignedIn: () => void = () => {}, stopWaitMs = SIGN_IN_STOP_WAIT_MS) {
    this.onSignedIn = onSignedIn;
    this.stopWaitMs = stopWaitMs;
  }

  async start(runtime: AntigravityRuntime, profile: AntigravityProfile): Promise<ProviderAuthenticationStart> {
    this.cancel();
    this.taken = null;
    const attempt = this.attempt;
    await antigravitySignInsStopped(profile.tokenPath, this.stopWaitMs);
    let foundUrl!: (value: ReturnType<typeof parseAntigravityAuthorizationUrl>) => void;
    let failUrl!: (error: Error) => void;
    const urlPromise = new Promise<ReturnType<typeof parseAntigravityAuthorizationUrl>>((resolveUrl, reject) => {
      foundUrl = resolveUrl;
      failUrl = reject;
    });
    const relay = await botBox.openRelay();
    if (attempt !== this.attempt) {
      relay?.close();
      throw new Error(CANCELLED);
    }
    let client: AntigravityAcpClient;
    const held = { tokenPath: profile.tokenPath, key: {} };
    try {
      // Security: refuses, before anything is spawned, while an earlier sign-in runtime on the profile still runs once the
      // wait above ran out, or while the profile stores a token set aside from a sign-in nobody took.
      holdAntigravitySignIn(held.tokenPath, held.key);
    } catch (error) {
      relay?.close();
      throw error;
    }
    this.held = held;
    try {
      client = new AntigravityAcpClient(runtime, profile, profile.directory, (url) => {
        try { foundUrl(parseAntigravityAuthorizationUrl(url)); }
        catch (error) { failUrl(error instanceof Error ? error : new Error(String(error))); }
      }, relay ?? undefined);
      watchAntigravitySignInRuntime(held.tokenPath, held.key, client.exited);
    } catch (error) {
      relay?.close();
      this.letGo();
      throw error;
    }
    const closeAll = () => {
      client.close();
      relay?.close();
    };
    this.stopStarting = closeAll;
    try {
      await client.initialize();
      const expiresAt = Date.now() + AUTH_TIMEOUT_MS;
      const authenticated = client.request("authenticate", { methodId: "oauth-personal" }, AUTH_TIMEOUT_MS, async () => new SignInExpired());
      let startupTimer: ReturnType<typeof setTimeout> | undefined;
      const startupTimeout = new Promise<never>((_resolve, reject) => {
        startupTimer = setTimeout(() => reject(new Error("Google sign-in did not start in time.")), STARTUP_TIMEOUT_MS);
        startupTimer.unref?.();
      });
      const outcome = await Promise.race([
        urlPromise.then((request) => ({ kind: "url" as const, request })),
        authenticated.then(() => ({ kind: "done" as const })),
        startupTimeout,
      ]).finally(() => {
        if (startupTimer) clearTimeout(startupTimer);
      });
      if (attempt !== this.attempt) throw new Error(CANCELLED);
      this.stopStarting = null;
      if (outcome.kind === "done") {
        closeAll();
        this.unaccepted = { flowId: null, expiresAt, runtime, key: held.key };
        this.onSignedIn();
        return { phase: "succeeded", flowId: null, authorizationUrl: null, expiresAt: null };
      }
      const flow: AuthFlow = {
        id: randomUUID(),
        client,
        relay,
        completed: authenticated.then(
          () => {
            if (!this.end(flow, "succeeded")) return;
            this.unaccepted = { flowId: flow.id, expiresAt: flow.expiresAt, runtime, key: held.key };
            this.onSignedIn();
          },
          (error) => {
            const { phase, message } = failureLine(error);
            if (this.end(flow, phase, message)) this.letGo();
            throw new Error(message);
          },
        ).finally(closeAll),
        pending: { redirectUri: outcome.request.redirectUri, state: outcome.request.state },
        expiresAt,
        callbackSent: false,
      };
      flow.completed.catch(() => {});
      this.flow = flow;
      return {
        phase: "waiting",
        flowId: flow.id,
        authorizationUrl: outcome.request.authorizationUrl,
        expiresAt: new Date(flow.expiresAt).toISOString(),
      };
    } catch (error) {
      if (this.stopStarting === closeAll) this.stopStarting = null;
      closeAll();
      this.letGo();
      throw attempt === this.attempt ? error : new Error(CANCELLED);
    }
  }

  private letGo(): void {
    const held = this.held;
    if (!held) return;
    this.held = null;
    releaseAntigravitySignIn(held.tokenPath, held.key);
  }

  /** False when another outcome already ended this sign-in. */
  private end(flow: AuthFlow, phase: Exclude<ProviderAuthenticationStatus["phase"], "waiting" | "verifying">, message?: string): boolean {
    if (this.flow !== flow) return false;
    this.flow = null;
    this.ended = { phase, flowId: flow.id, authorizationUrl: null, expiresAt: null, ...(message ? { message } : {}) };
    return true;
  }

  async get(flowId: string): Promise<ProviderAuthenticationStatus> {
    const flow = this.flow;
    if (flow && flow.id === flowId) {
      return {
        phase: flow.callbackSent ? "verifying" : "waiting",
        flowId,
        authorizationUrl: null,
        expiresAt: new Date(flow.expiresAt).toISOString(),
      };
    }
    const ended = this.ended;
    if (ended && ended.flowId === flowId) {
      const unaccepted = this.unaccepted;
      if (ended.phase !== "succeeded" || !unaccepted || unaccepted.flowId !== flowId || Date.now() < unaccepted.expiresAt) return { ...ended };
      // The runtime finished in time, but the browser came back for it too late.
      this.unaccepted = null;
      this.letGo();
      const expired: ProviderAuthenticationStatus = { phase: "expired", flowId, authorizationUrl: null, expiresAt: null, message: EXPIRED };
      this.ended = expired;
      return { ...expired };
    }
    return { phase: "expired", flowId, authorizationUrl: null, expiresAt: null, message: EXPIRED };
  }

  async complete(flowId: string, callbackUrl: string): Promise<void> {
    const flow = this.flow;
    if (!flow || flow.id !== flowId || Date.now() >= flow.expiresAt) {
      throw new Error("This Google sign-in is no longer active. Start again.");
    }
    if (flow.callbackSent) throw new Error(ALREADY_SENT);
    const callback = validateAntigravityCallbackUrl(flow.pending, callbackUrl);
    flow.callbackSent = true;
    try {
      await forwardAntigravityCallback(callback, flow.relay ?? undefined);
    } catch {
      flow.callbackSent = false;
      throw new Error(NOT_DELIVERED);
    }
    await flow.completed;
  }

  /** The browser session that started the sign-in takes the runtime's success, the runtime that signed in and the key
   * the sign-in holds the profile by: accepted once and only before it expires; already for the one taken before. One
   * taken too late reads expired from then on. */
  accept(flowId: string | null): { acceptance: "accepted"; runtime: AntigravityRuntime; key: object } | { acceptance: Exclude<ProviderAuthenticationAcceptance, "accepted"> } {
    const unaccepted = this.unaccepted;
    if (unaccepted && unaccepted.flowId === flowId && Date.now() < unaccepted.expiresAt) {
      this.unaccepted = null;
      this.taken = { flowId };
      this.held = null;
      return { acceptance: "accepted", runtime: unaccepted.runtime, key: unaccepted.key };
    }
    if (!unaccepted && this.taken && this.taken.flowId === flowId) return { acceptance: "already" };
    if (unaccepted && unaccepted.flowId === flowId) {
      this.unaccepted = null;
      this.letGo();
      if (this.ended?.phase === "succeeded" && this.ended.flowId === flowId) {
        this.ended = { phase: "expired", flowId, authorizationUrl: null, expiresAt: null, message: EXPIRED };
      }
    }
    return { acceptance: "rejected" };
  }

  /** The sign-in taken for `flowId` could not be stored, so it does not count: reading it again is rejected. */
  untake(flowId: string | null): void {
    if (this.taken?.flowId === flowId) this.taken = null;
    if (this.ended?.phase === "succeeded" && this.ended.flowId === flowId) {
      this.ended = { phase: "failed", flowId, authorizationUrl: null, expiresAt: null, message: "Google sign-in could not be saved. Sign in again in a moment." };
    }
  }

  cancel(): void {
    this.attempt++;
    const starting = this.stopStarting;
    this.stopStarting = null;
    starting?.();
    const unaccepted = this.unaccepted;
    this.unaccepted = null;
    this.letGo();
    // A success the runtime gave but the browser has not taken yet ends cancelled too; one it took keeps reading succeeded.
    const ended = this.ended;
    if (unaccepted && ended && ended.phase === "succeeded" && ended.flowId === unaccepted.flowId) {
      this.ended = { phase: "cancelled", flowId: ended.flowId, authorizationUrl: null, expiresAt: null, message: CANCELLED };
    }
    const flow = this.flow;
    if (!flow || !this.end(flow, "cancelled", CANCELLED)) return;
    flow.client.close();
    flow.relay?.close();
  }
}
