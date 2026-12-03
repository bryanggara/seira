import type { ModelCatalog, ProviderAdapter } from "./contracts.ts";
import { MAX_RECOVERY_BACKUPS, selectionKey, uniqueSelections } from "./model-selection-schema.ts";
import { supportsWorkspaceFiles } from "./workspace.ts";
import type { ModelSelection } from "../shared/wire.ts";

type Engine = { driverKind: string; capabilities: ProviderAdapter["capabilities"] };
type Backup = Pick<ModelSelection, "instanceId" | "model">;

type RecoveryConfig<T extends Backup> = { automaticRecovery?: { enabled: boolean; backup?: T }; automaticRecoveryLaterBackups?: T[] };
type RecoveryPatch<T extends Backup> = { automaticRecovery: { enabled: boolean; backup?: T }; automaticRecoveryLaterBackups: T[] };

/** Every backup chosen for Automatic recovery, in order and each once, whether it is on or not. The later backups count
 * only after a first one: a client that knows only `automaticRecovery` clears it and leaves them stored, unused. */
export function chosenRecoveryBackups<T extends Backup>(cfg: RecoveryConfig<T>): T[] {
  const first = cfg.automaticRecovery?.backup;
  return first ? uniqueSelections([first, ...(cfg.automaticRecoveryLaterBackups ?? [])]) : [];
}

/** Whether a retry walks the installation's chain: a bot with no backups of its own, and later backups after the first.
 * Otherwise it goes by position, as a bot's own backups and a single backup always have. A message that started walking
 * the chain (`tried` carried on) keeps walking it while it is edited, also down to one backup. */
export function walksRecoveryChain(bot: { fallback?: Backup[] }, cfg: RecoveryConfig<Backup>, tried?: readonly string[]): boolean {
  return tried !== undefined || (!bot.fallback?.length && chosenRecoveryBackups(cfg).length > 1);
}

/** Where a recovery stands for one request: the position after its last backup, and each model it started on or tried. */
export type RecoveryProgress = { index?: number; tried?: readonly string[] };

/** `tried` with `selection` added once. */
export const withTried = (tried: readonly string[] | undefined, selection: Backup): string[] =>
  [...new Set([...tried ?? [], selectionKey(selection)])];

/** Which of `backups` a retry starts next, or -1. By position after the last one tried, unless it walks the chain: then
 * a model this request already started on or tried is never tried again, however the list was rebuilt or edited
 * meanwhile, and no more than MAX_RECOVERY_BACKUPS backups are tried in all. */
export function nextRecoveryIndex<T extends Backup>(
  backups: readonly T[], progress: RecoveryProgress, chain: boolean, usable: (candidate: T) => boolean = () => true,
): number {
  if (!chain) return backups.findIndex((candidate, index) => index >= (progress.index ?? 0) && usable(candidate));
  const left = untriedRecoveryBackups(backups, progress.tried ?? []);
  return backups.findIndex((candidate) => left.includes(candidate) && usable(candidate));
}

/** The backups a request walking the chain may still move to: none it started on or tried, and none once it has tried
 * MAX_RECOVERY_BACKUPS (`tried` also holds the model it started on). */
export function untriedRecoveryBackups<T extends Backup>(backups: readonly T[], tried: readonly string[]): T[] {
  return tried.length > MAX_RECOVERY_BACKUPS ? [] : backups.filter((candidate) => !tried.includes(selectionKey(candidate)));
}

/** Automatic recovery without the backups `gone` names, or undefined when it names none. Those left keep their order,
 * and the first left replaces a first backup that went; later backups with no first one stay unused. Off once none is left. */
export function withoutRecoveryBackups<T extends Backup>(cfg: RecoveryConfig<T>, gone: (selection: T) => boolean): RecoveryPatch<T> | undefined {
  const first = cfg.automaticRecovery?.backup, later = cfg.automaticRecoveryLaterBackups ?? [];
  if (!(first && gone(first)) && !later.some(gone)) return undefined;
  const left = later.filter((selection) => !gone(selection));
  const backup = first && gone(first) ? left.shift() : first;
  return { automaticRecovery: backup ? { enabled: cfg.automaticRecovery?.enabled ?? false, backup } : { enabled: false }, automaticRecoveryLaterBackups: left };
}

/** Takes the backups `gone` names out of `cfg`. Saved first, so a refused save changes nothing. */
export function dropRecoveryBackups<T extends Backup>(cfg: RecoveryConfig<T>, gone: (selection: T) => boolean,
  save: (recovery: RecoveryPatch<T>) => void): void {
  const recovery = withoutRecoveryBackups(cfg, gone);
  if (recovery) { save(recovery); Object.assign(cfg, recovery); }
}

/** The backups a bot's turn tries, in order, when its AI provably never started it: the bot's own list, which needs no
 * switch, or else the installation's chain while Automatic recovery is on. */
export function startupBackups(bot: { fallback?: Backup[] }, cfg: RecoveryConfig<Backup> = {}): Backup[] {
  if (bot.fallback?.length) return bot.fallback;
  return cfg.automaticRecovery?.enabled && cfg.automaticRecovery.backup ? chosenRecoveryBackups(cfg) : [];
}

export const offersModel = (models: Pick<ModelCatalog, "default" | "options"> | undefined, model: string): boolean =>
  Boolean(models && (model === models.default || models.options.some((option) => option.id === model)));

/** Whether a startup retry skips a backup whose engine no longer offers its model, instead of choosing it and ending
 * the recovery on the switch's refusal: only on the installation's chain. A bot's own backups and a single backup go
 * by position as before, and a takeover's list was already checked against the catalog. */
export function checksChainCatalog(bot: { fallback?: Backup[] }, chain: boolean, takeover: boolean): boolean {
  return chain && !takeover && !bot.fallback?.length;
}

/** An automatic switch must not strand the task without its tools or move its filesystem to another machine. A USB
 * phone is not one of those tools: only Codex and Pi drive one, Claude offers it on every desktop, and no Cloud has a
 * USB port, so counting it left a limited Claude bot with no backup but those two. */
export function recoveryCapabilityError(from: Engine, to: Engine): string | undefined {
  if (supportsWorkspaceFiles(from.driverKind) !== supportsWorkspaceFiles(to.driverKind)) {
    return "The backup cannot use the same workspace.";
  }
  const tools = ["agentsMcp", "computerMcp", "composioMcp", "dataMcp", "emailMcp", "githubMcp", "deviceMcp",
    "browserMcp", "localComputerMcp", "customMcp", "images"] as const;
  if (tools.some(key => from.capabilities[key] === true && to.capabilities[key] !== true)) {
    return "The backup does not support all of this AI's tools and attachments.";
  }
}
