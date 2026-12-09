// Google Antigravity through its official ACP server: managed runtime, isolated Google profile,
// model/mode configuration and OAuth.
import type { ApprovalMode } from "../../shared/approval-mode.ts";
import { dirname, join } from "node:path";
import { stageAntigravitySkills } from "./antigravity-skills.ts";
import { antigravityAccount } from "./antigravity-account.ts";
import type {
  DriverCreateInput,
  ModelCatalog,
  ProviderDriver,
  ProviderInstance,
  ProviderSnapshot,
  SendTurnInput,
} from "../contracts.ts";
import { createAcpDriver, type AcpConfig, type AcpSupport } from "./acp/core.ts";
import {
  antigravityClientInfo,
  antigravityOfferedModes,
  antigravityProfileAuthenticated,
  antigravityProfileDirectory,
  antigravityRuntimeIdentity,
  antigravitySessionSetup,
  antigravitySignInError,
  antigravityTokenPath,
  authorizationUrlFromLine,
  confirmAntigravitySignIn,
  adoptAntigravitySignIn,
  forgetAntigravitySignIn,
  noteAntigravitySignInRequired,
  prepareAntigravityProfile,
  probeAntigravityModels,
  removeAntigravitySignIn,
  validateAntigravityRuntime,
  verifyAntigravityBrowserHelper,
} from "./antigravity-acp.ts";
import { antigravityInvalidToolHistory, antigravityLimitFacts, watchAntigravityPromptOutcome } from "./antigravity-turn-outcome.ts";
import { AntigravityAuthController } from "./antigravity-auth.ts";
import { antigravityModeTrusted, antigravityReleaseParts } from "./antigravity-permission-modes.ts";
import {
  antigravityManagedInstallAvailable,
  installAntigravityRuntime,
  resolveAntigravityRuntime,
} from "./antigravity-runtime.ts";
import { resolveAntigravityReleaseAsset } from "./antigravity-release.ts";
import { AntigravityProcesses } from "./antigravity-processes.ts";
import { VERIFICATION_TEMP_KEY, scheduleAntigravityTempSweep } from "./antigravity-temp.ts";
import { augmentedPath } from "../env-path.ts";
import { bundledEngineCatalog } from "../model-manifest/bundled.ts";
import { currentEngineCatalog } from "../model-manifest/manifest.ts";

export const STATIC_ANTIGRAVITY_MODELS: ModelCatalog = bundledEngineCatalog("antigravity");

/** Bots saved before the thinking-level option hold ids like `gemini-3.8-flash-medium` or `gemini-4-argon-high`;
 * the official runtime offers only the base model with that option, so run the base at the saved level. A runtime
 * that still offers the suffixed id, or lacks the base, or a turn that chose its own level, keeps its selection. */
export function normalizeAntigravityTurn(turn: SendTurnInput, offeredModels: readonly string[]): SendTurnInput {
  if (turn.variant !== undefined) return turn;
  const match = turn.model?.match(/^(.+)-(low|medium|high)$/u);
  return match && offeredModels.includes(match[1]) && !offeredModels.includes(match[0])
    ? { ...turn, model: match[1], variant: match[2] }
    : turn;
}

/** Each approval's session mode by the names runtimes give it, preferred first: agy_acp_server offers `yolo` and
 * `auto_edit`, `agy acp` 1.5.19 offers `auto` and `accept-edits`. Auto runs as `default`: Antigravity has no reviewer
 * for it. */
const PERMISSION_MODES = {
  "full access": ["yolo", "auto"],
  "auto-accepted edits": ["auto_edit", "accept-edits"],
  "approval cards": ["default"],
} as const satisfies Record<string, readonly [string, ...string[]]>;
type PermissionLevel = keyof typeof PERMISSION_MODES;

function permissionLevel(fullAuto: boolean, approvalMode?: ApprovalMode): PermissionLevel {
  if (fullAuto || approvalMode === "full") return "full access";
  return approvalMode === "edits" ? "auto-accepted edits" : "approval cards";
}

/** The mode to send for this approval. Given the modes a session offers and its release, it is one of them that is
 * trusted on that release; null when there is none, since another mode could allow more or less than the person chose. */
export function antigravityPermissionMode(fullAuto: boolean, approvalMode?: ApprovalMode, offered?: readonly string[], version?: unknown): string | null {
  const names: readonly [string, ...string[]] = PERMISSION_MODES[permissionLevel(fullAuto, approvalMode)];
  if (!offered) return names[0];
  return names.find((name) => offered.includes(name) && antigravityModeTrusted(name, version)) ?? null;
}

export { antigravitySignInError };

const managedAsset = resolveAntigravityReleaseAsset();
const runtimeProcesses = new AntigravityProcesses();
/** Every model id an account here has been offered, beside the bundled catalog's. */
const offeredModels = new Set<string>();
/** The version of the runtime each instance's turns were last started on, known before it answers initialize. */
const launchedVersions = new Map<string, string | null>();
/** The runtime a turn's sign-in check found signed in, by the turn's environment: the launch resolves the runtime
 * again, and one the resolver picks in between is checked again before it starts. */
const checkedRuntimes = new WeakMap<object, string>();

const support: AcpSupport = {
  driverKind: "antigravityAgent",
  // Named for what people look for: Google moved personal Gemini subscriptions (free, AI Pro, AI Ultra) from Gemini CLI to Antigravity on 2026-06-18.
  displayName: "Google Gemini (Antigravity)",
  get models() { return currentEngineCatalog("antigravity"); },
  defaultCli: "agy", // migration alias: resolveAntigravityRuntime treats it as managed
  nativeSource: "antigravity.acp",
  loginNote: "Antigravity needs a Google account — choose Sign in with Google in engine setup",
  install: {
    docsUrl: "https://github.com/agentclientprotocol/registry/tree/main/antigravity-acp",
    ...(managedAsset
      ? { managed: { label: "Install official Antigravity", downloadBytes: managedAsset.archiveBytes } }
      : {}),
  },
  images: true,
  spawnArgs: () => [],
  selectModel: { configId: "model" },
  modelVariants: true,
  normalizeSessionSelection: normalizeAntigravityTurn,
  // Google's server reads its new-session default from this variable (agy_acp_server 1.4.3
  // model_selection.get_default_model_id); a later switch re-fetches the model list (1.3-1.8 s).
  sessionModelEnv: "AGY_ACP_DEFAULT_MODEL",
  sessionScopedApproval: true,
  resumeMethod: "resume",
  clientFileSystem: true,
  clientReadRoots: (turn) => [...(turn.skillFiles ?? []).map(dirname), ...(turn.folders?.grants ?? []).map((grant) => grant.path)],
  clientWriteRoots: (turn) => (turn.folders?.grants ?? []).filter((grant) => grant.write).map((grant) => grant.path),
  sanitizeToolPayload: true,

  resolveCommand: async (env, config, instanceId) => {
    const runtime = await resolveAntigravityRuntime(config.cli, env);
    const profile = await prepareAntigravityProfile({ instanceId, runtime, baseEnv: env });
    const checked = checkedRuntimes.get(env);
    if (checked !== undefined && checked !== antigravityRuntimeIdentity(runtime) && !(await antigravityProfileAuthenticated(profile, runtime))) {
      throw new Error(support.loginNote);
    }
    launchedVersions.set(instanceId, runtime.version);
    if (profile.tempDirectory) scheduleAntigravityTempSweep(instanceId);
    return {
      command: runtime.executablePath,
      args: process.platform === "linux" ? ["--uid="] : [],
      env: profile.environment,
      ro: [join(profile.directory, "seira-skills")],
    };
  },

  resolveModels: async (env, config, instanceId) => {
    const runtime = await resolveAntigravityRuntime(config.cli, env);
    const profile = await prepareAntigravityProfile({ instanceId, runtime, baseEnv: env });
    if (!(await antigravityProfileAuthenticated(profile, runtime))) throw new Error(support.loginNote);
    const catalog = await probeAntigravityModels({
      runtime,
      profile,
      fallbackDefault: currentEngineCatalog("antigravity").default,
    });
    for (const option of catalog.options) offeredModels.add(option.id);
    return catalog;
  },

  pickAuthMethod: (methods) => methods.some((method) => method.id === "oauth-personal")
    ? "oauth-personal"
    : null,
  authFailure: "fail",
  // With a stored token Google no longer honours, agy_acp_server 1.4.3 prints its sign-in link and waits on
  // `authenticate`.
  signInRequest: {
    stderrLine: (line) => authorizationUrlFromLine(line) !== null,
    rpcError: antigravitySignInError,
    // Security: the shared ACP hook does not say which of the instance's processes asked, so the refusal is held against
    // every runtime and ends any sign-in confirmed without a token here.
    required: (instanceId) => noteAntigravitySignInRequired(antigravityTokenPath(instanceId), undefined),
  },
  processStarted: (child, instanceId) => runtimeProcesses.track(instanceId, child),
  sessionSetupParams: antigravitySessionSetup,
  // One model family's quota is not the account's: Gemini and the models that share another allowance keep running.
  limitFacts: (_text, model) => antigravityLimitFacts(model, [...support.models.options.map((option) => option.id), ...offeredModels]),
  clientInfo: (instanceId) => antigravityClientInfo(launchedVersions.get(instanceId)),
  promptOutcome: (instanceId, sessionId) => watchAntigravityPromptOutcome(support.displayName, antigravityProfileDirectory(instanceId), sessionId),
  promptInvalidatedSession: antigravityInvalidToolHistory,
  requireAuthenticationBeforeSpawn: true,
  isAuthenticated: async (env, config, instanceId) => {
    try {
      const runtime = await resolveAntigravityRuntime(config.cli, env);
      const profile = await prepareAntigravityProfile({ instanceId, runtime, baseEnv: env });
      const authenticated = await antigravityProfileAuthenticated(profile, runtime);
      if (authenticated) checkedRuntimes.set(env, antigravityRuntimeIdentity(runtime));
      return authenticated;
    } catch {
      return false;
    }
  },
  snapshot: async (env, config, instanceId): Promise<ProviderSnapshot> => {
    try {
      const runtime = await resolveAntigravityRuntime(config.cli, env);
      const profile = await prepareAntigravityProfile({ instanceId, runtime, baseEnv: env });
      return {
        state: "available",
        version: runtime.version,
        authenticated: await antigravityProfileAuthenticated(profile, runtime),
        account: await antigravityAccount(profile.tokenPath),
      };
    } catch (error) {
      return { state: "unavailable", reason: error instanceof Error ? error.message : String(error) };
    }
  },

  configureSession: async ({ request, sessionId, config, turn, configOptions, agentInfo }) => {
    if (antigravityReleaseParts(agentInfo?.version) === null) {
      throw new Error("Seira cannot confirm how this version of Antigravity applies permission modes, so it did not run the turn. Update Antigravity, or switch this bot to another AI.");
    }
    if (!Array.isArray(configOptions) || !configOptions.some(option => option?.id === "mode")) {
      throw new Error(`Antigravity offers no permission mode setting, so Seira cannot apply ${permissionLevel(config.fullAuto, turn.approvalMode)}.`);
    }
    const offered = antigravityOfferedModes(configOptions);
    if (!offered.length) throw new Error("Antigravity lists a permission mode setting with no mode Seira can read.");
    const wanted = antigravityPermissionMode(config.fullAuto, turn.approvalMode, offered, agentInfo?.version);
    if (!wanted) throw new Error(`Antigravity offers no permission mode for ${permissionLevel(config.fullAuto, turn.approvalMode)} that Seira can confirm on this version.`);
    const result = await request("session/set_config_option", {
      sessionId,
      configId: "mode",
      value: wanted,
    });
    const mode = Array.isArray(result?.configOptions)
      ? result.configOptions.find((option: any) => option?.id === "mode")?.currentValue
      : undefined;
    if (mode !== wanted) throw new Error(`Antigravity did not apply ${wanted} permission mode.`);
  },
};

const AcpAntigravityDriver = createAcpDriver(support);

export const AntigravityDriver: ProviderDriver<AcpConfig> = {
  ...AcpAntigravityDriver,
  async create(input: DriverCreateInput<AcpConfig>): Promise<ProviderInstance> {
    const base = await AcpAntigravityDriver.create(input);
    scheduleAntigravityTempSweep(input.instanceId);
    scheduleAntigravityTempSweep(VERIFICATION_TEMP_KEY);
    const tokenPath = antigravityTokenPath(input.instanceId);
    // A sign-in confirmed without a token is stored and held by the instance of its account: one this replaces while it
    // still runs, under the same id, leaves none.
    const confirmation = {};
    adoptAntigravitySignIn(tokenPath, confirmation);
    // The runtime finishing a sign-in changes nothing here until the browser session that started it takes it.
    const auth = new AntigravityAuthController();
    let signingOut: Promise<void> = Promise.resolve();
    let installFailure: string | undefined;
    const runtimeAndProfile = async () => {
      // A GUI launch's raw PATH may omit the official runtime the model picker found.
      const environment = { ...process.env, ...input.environment, PATH: augmentedPath() };
      const runtime = await resolveAntigravityRuntime(input.config.cli, environment);
      const profile = await prepareAntigravityProfile({
        instanceId: input.instanceId,
        runtime,
        baseEnv: environment,
      });
      return { runtime, profile };
    };
    return {
      ...base,
      adapter: {
        ...base.adapter,
        sendTurn: async (turn) => base.adapter.sendTurn(stageAntigravitySkills(turn, antigravityProfileDirectory(input.instanceId))),
      },
      get models() {
        return base.models;
      },
      get modelsUnconfirmed() {
        return base.modelsUnconfirmed;
      },
      snapshot: async () => {
        const snapshot = await base.snapshot();
        if (snapshot.state === "available") installFailure = undefined;
        return snapshot.state === "unavailable" && installFailure
          ? { ...snapshot, reason: installFailure }
          : snapshot;
      },
      ...(antigravityManagedInstallAvailable()
        ? {
            installRuntime: async () => {
              installFailure = undefined;
              try {
                await installAntigravityRuntime({ validate: validateAntigravityRuntime });
              } catch (error) {
                installFailure = error instanceof Error ? error.message : String(error);
                throw error;
              }
            },
          }
        : {}),
      authenticationMethod: "callback-url",
      startAuthentication: async () => {
        await signingOut;
        const { runtime, profile } = await runtimeAndProfile();
        await verifyAntigravityBrowserHelper(profile);
        return auth.start(runtime, profile);
      },
      getAuthentication: async (flowId) => auth.get(flowId),
      completeAuthentication: async (flowId, callbackUrl) => auth.complete(flowId, callbackUrl),
      cancelAuthentication: async () => auth.cancel(),
      authenticationAccepted: (flowId) => {
        const taken = auth.accept(flowId);
        if (taken.acceptance !== "accepted") return taken.acceptance;
        try {
          confirmAntigravitySignIn(tokenPath, confirmation, taken.runtime, taken.key);
        } catch (error) {
          auth.untake(flowId);
          throw error;
        }
        // A read already under way joins this one; one that ended before may have found no sign-in to use.
        void base.refreshModels?.();
        return taken.acceptance;
      },
      // A runtime process keeps the account it started with, and can write the token file again as it exits: the
      // sign-in is removed at once, and once more when those processes are gone. A new sign-in waits for that.
      signOut: async () => {
        auth.cancel();
        await base.adapter.stopAll();
        await removeAntigravitySignIn(input.instanceId);
        if (!runtimeProcesses.count(input.instanceId)) return;
        signingOut = runtimeProcesses.stopped(input.instanceId)
          .then(() => removeAntigravitySignIn(input.instanceId))
          .catch((error) => console.warn(`antigravity: could not finish the sign-out: ${error instanceof Error ? error.message : String(error)}`));
      },
      dispose: async () => {
        auth.cancel();
        forgetAntigravitySignIn(tokenPath, confirmation);
        await base.dispose();
      },
    };
  },
};
