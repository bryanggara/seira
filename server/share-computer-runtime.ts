// "Share this computer" on the desktop: this process runs the public address (a server-kind tunnel) itself.
// Security: requests that arrive through the address enter on an IPC listener, so request-auth never gives them loopback trust.
import { createServer as createNetServer } from "node:net";

import { MANAGED_COMPANION_ORIGIN_PORT } from "../electron/companion-origin-gateway.mjs";
import {
  cleanupTunnelOrigin,
  cloudflaredPath,
  controlPlaneProblem,
  createTunnelAccount,
  createTunnelOrigin,
  describeTunnelAccount,
  guardianEntry,
  openTunnelCredentials,
  startTunnel,
  tunnelAccess,
  tunnelAddressRefusal,
  type CompanionOriginEndpoint,
  type ManagedTunnelState,
  type RunningTunnel,
  type TunnelAccount,
} from "./tunnel.ts";

export type SharePhase = "off" | "needs-account" | "starting" | "on" | "error";

/** One fixed word for the reason; the page chooses the text. */
export type ShareProblem = "unavailable" | "busy" | "limit" | "phone" | "connector";

export interface ShareSnapshot {
  enabled: boolean;
  state: SharePhase;
  address: string | null;
  accountEmail?: string;
  problem?: ShareProblem;
}

export class ShareAccountError extends Error {
  readonly code: "unavailable" | "codeWrong" | "email";
  constructor(code: "unavailable" | "codeWrong" | "email", message: string) {
    super(message);
    this.code = code;
  }
}

export interface ShareComputerDeps {
  dataDir: string;
  version?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  machineName?: string;
  enabled(): boolean;
  setEnabled(on: boolean): void;
  openListener(socketPath: string): Promise<void>;
  closeListener(): Promise<void>;
  /** Ends every session that an email sign-in made. Keeps paired phones. */
  signOutMembers(): void;
  log?(line: string): void;
  /** Test seams. */
  seams?: {
    startTunnel?: typeof startTunnel;
    account?: () => TunnelAccount;
    binary?: () => string | null;
    guardian?: () => string | null;
    originPortFree?: (port: number) => Promise<boolean>;
    startWaitMs?: number;
  };
}

export interface ShareComputer {
  snapshot(): ShareSnapshot;
  /** The public address while it answers, else null. Cheap: no file is read. */
  address(): string | null;
  requestCode(email: string): Promise<void>;
  verifyCode(email: string, code: string): Promise<ShareSnapshot>;
  start(): Promise<ShareSnapshot>;
  stop(): Promise<ShareSnapshot>;
  /** At server start: brings the address back when the owner left sharing on. */
  resume(): Promise<void>;
  /** At server stop: ends the address without changing the saved choice. */
  shutdown(): Promise<void>;
}

const START_WAIT_MS = 20_000;

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createNetServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
}

export function createShareComputer(deps: ShareComputerDeps): ShareComputer {
  const env = deps.env ?? process.env;
  const seams = deps.seams ?? {};
  const log = deps.log ?? (() => undefined);
  let account: TunnelAccount | null = null;
  let tunnel: RunningTunnel | null = null;
  let origin: CompanionOriginEndpoint | null = null;
  let tunnelState: ManagedTunnelState | null = null;
  let starting = false;
  let problem: ShareProblem | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.then(() => undefined, () => undefined);
    return next;
  };

  const peekEmail = (): string | null => describeTunnelAccount(openTunnelCredentials(deps.dataDir).read()).email;

  const accountService = (): TunnelAccount => {
    account ??= seams.account
      ? seams.account()
      : createTunnelAccount({
          dataDir: deps.dataDir,
          version: deps.version,
          env,
          ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
          ...(deps.machineName ? { machineName: deps.machineName } : {}),
          recovery: { running: () => tunnel },
          log: (line) => log(`share: ${line}`),
        });
    return account;
  };

  const snapshot = (): ShareSnapshot => {
    const enabled = deps.enabled();
    const email = peekEmail();
    const base = { enabled, address: null as string | null, ...(email ? { accountEmail: email } : {}) };
    const failed = (): ShareSnapshot => ({ ...base, state: "error", ...(problem ? { problem } : { problem: "unavailable" as const }) });
    if (starting) return { ...base, state: "starting" };
    if (!enabled) return problem ? failed() : { ...base, state: "off" };
    if (!email) return { ...base, state: "needs-account" };
    if (!tunnel) return problem ? failed() : { ...base, state: "starting" };
    if (tunnelState?.status === "ready") return { ...base, state: "on", address: tunnel.address };
    if (tunnelState?.status === "unavailable") return { ...base, state: "error", problem: "connector" };
    return { ...base, state: "starting" };
  };

  const teardown = async (): Promise<void> => {
    const running = tunnel;
    tunnel = null;
    tunnelState = null;
    account?.service.dispose();
    account = null;
    if (running) await running.stop().catch(() => undefined);
    await deps.closeListener().catch(() => undefined);
    if (origin) cleanupTunnelOrigin(origin);
    origin = null;
  };

  const begin = async (): Promise<ShareSnapshot> => {
    problem = null;
    if (tunnel) return snapshot();
    if (!peekEmail()) return { ...snapshot(), state: "needs-account" };
    if (controlPlaneProblem(env)) {
      problem = "unavailable";
      return snapshot();
    }
    const binary = seams.binary ? seams.binary() : cloudflaredPath(deps.dataDir, env);
    const guardian = seams.guardian ? seams.guardian() : guardianEntry();
    if (!binary || !guardian) {
      problem = "connector";
      return snapshot();
    }
    const originPort = Number(env.SEIRA_TUNNEL_ORIGIN_PORT || MANAGED_COMPANION_ORIGIN_PORT);
    if (!(await (seams.originPortFree ?? portFree)(originPort))) {
      problem = "phone";
      return snapshot();
    }
    const wasEnabled = deps.enabled();
    const giveUp = async (reason: ShareProblem): Promise<ShareSnapshot> => {
      problem = reason;
      starting = false;
      await teardown();
      if (!wasEnabled) deps.setEnabled(false);
      return snapshot();
    };
    deps.setEnabled(true);
    starting = true;
    try {
      const service = accountService();
      const state = await service.service.retry().catch(() => null);
      if (state?.status === "signed-out") {
        starting = false;
        await teardown();
        if (!wasEnabled) deps.setEnabled(false);
        return { ...snapshot(), state: "needs-account" };
      }
      const access = tunnelAccess(service.credentials.read(), env);
      if (!access) {
        const refusal = state ? tunnelAddressRefusal(state) : null;
        return await giveUp(refusal?.code === "endpoint_capacity" ? "busy" : refusal?.code === "endpoint_limit" ? "limit" : "unavailable");
      }
      origin = createTunnelOrigin();
      await deps.openListener(origin.socketPath);
      const run = (seams.startTunnel ?? startTunnel)({
        dataDir: deps.dataDir,
        access,
        originTarget: { pid: process.pid, socketPath: origin.socketPath },
        binaryPath: binary,
        guardian,
        env,
        ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
        onState: (next) => {
          tunnelState = next;
        },
      });
      tunnel = run;
      run.started.catch((error: unknown) => log(`share: ${error instanceof Error ? error.message : String(error)}`));
      void service.service.restore().catch(() => undefined);
      await Promise.race([
        run.started.catch(() => null),
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, seams.startWaitMs ?? START_WAIT_MS);
          timer.unref?.();
        }),
      ]);
      starting = false;
      if (tunnelState?.status === "unavailable") return await giveUp("connector");
      return snapshot();
    } catch (error) {
      log(`share: ${error instanceof Error ? error.message : String(error)}`);
      starting = false;
      return await giveUp("unavailable");
    } finally {
      starting = false;
    }
  };

  return {
    snapshot,
    address: () => (tunnel && tunnelState?.status === "ready" ? tunnel.address : null),
    async requestCode(email) {
      if (controlPlaneProblem(env)) throw new ShareAccountError("unavailable", "Sign-in is not available right now.");
      try {
        await accountService().service.requestCode(email);
      } catch (error) {
        log(`share: code request failed: ${error instanceof Error ? error.message : String(error)}`);
        throw new ShareAccountError("email", "Could not send a code to that address.");
      }
    },
    async verifyCode(email, code) {
      if (controlPlaneProblem(env)) throw new ShareAccountError("unavailable", "Sign-in is not available right now.");
      try {
        await accountService().service.verifyCode(email, code);
      } catch (error) {
        log(`share: sign-in failed: ${error instanceof Error ? error.message : String(error)}`);
        throw new ShareAccountError("codeWrong", "That code did not work.");
      }
      if (!peekEmail()) throw new ShareAccountError("codeWrong", "That code did not work.");
      return snapshot();
    },
    start: () => serialize(begin),
    stop: () =>
      serialize(async () => {
        deps.setEnabled(false);
        problem = null;
        starting = false;
        await teardown();
        deps.signOutMembers();
        return snapshot();
      }),
    resume: () =>
      serialize(async () => {
        if (deps.enabled()) await begin();
      }),
    shutdown: () => serialize(teardown),
  };
}
