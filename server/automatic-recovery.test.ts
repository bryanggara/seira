import { describe, expect, it } from "vitest";
import { checksChainCatalog, chosenRecoveryBackups, nextRecoveryIndex, offersModel, recoveryCapabilityError, startupBackups, untriedRecoveryBackups,
  walksRecoveryChain, dropRecoveryBackups, withoutRecoveryBackups, withTried } from "./automatic-recovery.ts";

describe("automatic recovery capabilities", () => {
  const engine = { driverKind: "qwenAgent", capabilities: {
    sessionModelSwitch: "unsupported" as const, agentsMcp: true, browserMcp: true,
    customMcp: true, dataMcp: true, emailMcp: true, images: true,
  } };
  it("keeps a compatible local workspace and rejects losing a tool or attachment", () => {
    expect(recoveryCapabilityError(engine, { ...engine, driverKind: "claudeAgent" })).toBeUndefined();
    for (const key of ["agentsMcp", "browserMcp", "customMcp", "dataMcp", "emailMcp", "images"] as const) {
      expect(recoveryCapabilityError(engine, { ...engine, capabilities: { ...engine.capabilities, [key]: false } })).toMatch(/tools and attachments/);
    }
  });
  it("lets a limited Claude bot carry on with an engine that has every tool but a USB phone", () => {
    const claude = { driverKind: "claudeAgent", capabilities: { sessionModelSwitch: "in-session" as const, agentsMcp: true, customMcp: true,
      computerMcp: true, composioMcp: true, phoneMcp: true, browserMcp: true, dataMcp: true, emailMcp: true, deviceMcp: true, images: true } };
    const { phoneMcp: _phone, ...rest } = claude.capabilities;
    const opencode = { driverKind: "opencodeAgent", capabilities: { ...rest, sessionModelSwitch: "unsupported" as const, localComputerMcp: true } };
    expect(recoveryCapabilityError(claude, opencode)).toBeUndefined();
    expect(recoveryCapabilityError(claude, { ...opencode, capabilities: { ...opencode.capabilities, browserMcp: false } })).toMatch(/tools and attachments/);
  });
  it("does not silently move work to a file-less engine", () => {
    expect(recoveryCapabilityError(engine, { ...engine, driverKind: "openai-compat" })).toMatch(/same workspace/);
  });
});

describe("startup backups", () => {
  const own = [{ instanceId: "codex", model: "gpt-5.5" }, { instanceId: "gemini", model: "gemini-3-pro" }];
  const app = { instanceId: "qwen", model: "qwen3-coder" };
  const b = { instanceId: "claude", model: "claude-sonnet-5" }, c = { instanceId: "pi", model: "pi-model" };
  const on = (later?: typeof own) => ({ automaticRecovery: { enabled: true, backup: app }, ...(later ? { automaticRecoveryLaterBackups: later } : {}) });
  it("tries a bot's own backups in order whether or not Automatic recovery is on", () => {
    expect(startupBackups({ fallback: own }, { automaticRecovery: { enabled: false } })).toEqual(own);
    expect(startupBackups({ fallback: own }, { automaticRecovery: { enabled: false, backup: app } })).toEqual(own);
    expect(startupBackups({ fallback: own }, on([b, c]))).toEqual(own);
    expect(startupBackups({ fallback: own })).toEqual(own);
  });
  it("uses the installation's chain only while Automatic recovery is on, for a bot with none of its own", () => {
    expect(startupBackups({ fallback: [] }, on())).toEqual([app]);
    expect(startupBackups({}, on([b, c]))).toEqual([app, b, c]);
    expect(startupBackups({}, { automaticRecovery: { enabled: false, backup: app }, automaticRecoveryLaterBackups: [b] })).toEqual([]);
    expect(startupBackups({}, { automaticRecovery: { enabled: false } })).toEqual([]);
    expect(startupBackups({}, { automaticRecoveryLaterBackups: [b] })).toEqual([]);
    expect(startupBackups({})).toEqual([]);
  });
  it("tries each model of the chain once, where it first appears, whatever its effort", () => {
    expect(startupBackups({}, on([b, c, b]))).toEqual([app, b, c]);
    expect(startupBackups({}, on([{ ...app, effort: "high" } as typeof app, b]))).toEqual([app, b]);
    expect(chosenRecoveryBackups({ automaticRecovery: { enabled: false, backup: b }, automaticRecoveryLaterBackups: [c, b] })).toEqual([b, c]);
  });
  it("leaves later backups unused while there is no first one, as a client that knows only one backup clears it", () => {
    expect(chosenRecoveryBackups({ automaticRecoveryLaterBackups: [c] })).toEqual([]);
    expect(chosenRecoveryBackups({ automaticRecovery: { enabled: false }, automaticRecoveryLaterBackups: [b, c] })).toEqual([]);
    expect(startupBackups({}, { automaticRecovery: { enabled: true }, automaticRecoveryLaterBackups: [b, c] })).toEqual([]);
  });
});

describe("next recovery backup", () => {
  const a = { instanceId: "codex", model: "gpt-5.5" }, b = { instanceId: "claude", model: "claude-sonnet-5" };
  const c = { instanceId: "pi", model: "pi-model" }, d = { instanceId: "qwen", model: "qwen3-coder" };
  const chain = (first: typeof a, ...later: typeof a[]) => ({ automaticRecovery: { enabled: true, backup: first }, automaticRecoveryLaterBackups: later });
  const tried = (...selections: typeof a[]) => selections.reduce<string[]>((keys, selection) => withTried(keys, selection), []);
  it("walks the chain only for a bot with no backups of its own and more than one chosen", () => {
    expect(walksRecoveryChain({}, chain(a, b))).toBe(true);
    expect(walksRecoveryChain({ fallback: [b, a, c] }, chain(a, b))).toBe(false);
    expect(walksRecoveryChain({}, chain(a))).toBe(false);
    expect(walksRecoveryChain({}, { automaticRecovery: { enabled: true }, automaticRecoveryLaterBackups: [a, b] })).toBe(false);
  });
  it("keeps walking the chain for a message that started on it, also once it is edited down to one backup", () => {
    // From a, the chain [b, c] tried b; then the chain becomes [c] alone. By position, index 1 would skip c.
    const single = chain(c), progress = { index: 1, tried: tried(a, b) };
    expect(walksRecoveryChain({}, single, progress.tried)).toBe(true);
    expect(nextRecoveryIndex(startupBackups({}, single), progress, walksRecoveryChain({}, single, progress.tried))).toBe(0);
    // Turning recovery off or clearing the backup still ends it.
    expect(nextRecoveryIndex(startupBackups({}, { ...single, automaticRecovery: { enabled: false, backup: c } }), progress, true)).toBe(-1);
    expect(nextRecoveryIndex(startupBackups({}, { automaticRecovery: { enabled: true }, automaticRecoveryLaterBackups: [c] }), progress, true)).toBe(-1);
    // A message that started by position stays by position: a single app-wide backup and a bot's own list.
    expect(walksRecoveryChain({}, single)).toBe(false);
    expect(walksRecoveryChain({ fallback: [b, c] }, chain(b, c))).toBe(false);
    expect(nextRecoveryIndex(startupBackups({}, single), { index: 1 }, walksRecoveryChain({}, single))).toBe(-1);
  });
  it("keeps a bot's own backups going by position, so a list holding the model it started on still reaches it", () => {
    // The bot runs on a; its own list is [b, a, c]. b failed, so the next is a, as before the chain existed.
    const own = [b, a, c];
    expect(nextRecoveryIndex(own, { index: 1, tried: tried(a, b) }, false)).toBe(1);
    expect(nextRecoveryIndex(own, { index: 2, tried: tried(a, b, a) }, false)).toBe(2);
    expect(nextRecoveryIndex(own, { index: 3 }, false)).toBe(-1);
    expect(nextRecoveryIndex(own, { index: 0 }, false, (candidate) => candidate !== b)).toBe(1);
  });
  it("never tries a model of the chain twice, however its list is rebuilt", () => {
    expect(nextRecoveryIndex([b, c, d], { index: 1, tried: tried(a, b) }, true)).toBe(1);
    expect(nextRecoveryIndex([c, b, d], { index: 1, tried: tried(a, b) }, true)).toBe(0);
    expect(nextRecoveryIndex([a, b, c], { index: 0, tried: tried(a) }, true)).toBe(1);
    expect(nextRecoveryIndex([b, c], { tried: tried(a, b, c) }, true)).toBe(-1);
    expect(untriedRecoveryBackups([a, b, c, d], tried(a, c))).toEqual([b, d]);
  });
  it("tries at most five backups for one request, even when the chain is edited while it recovers", () => {
    const models = Array.from({ length: 12 }, (_, index) => ({ instanceId: `engine-${index}`, model: "m" }));
    let keys = tried(models[0]!), attempts = 0;
    // Each hop sees a freshly edited chain of five models it has not tried yet.
    for (let hop = 1; hop < models.length; hop += 1) {
      const fresh = models.slice(hop, hop + 5);
      const next = nextRecoveryIndex(fresh, { tried: keys }, true);
      if (next < 0) break;
      attempts += 1;
      keys = withTried(keys, fresh[next]!);
    }
    expect(attempts).toBe(5);
    expect(untriedRecoveryBackups(models, keys)).toEqual([]);
  });
  it("skips a chain backup whose engine no longer offers its model, and checks only the installation's chain", () => {
    const catalogs: Record<string, { default: string; options: Array<{ id: string; label: string }> }> = {
      codex: { default: "gpt-5.5", options: [{ id: "gpt-5.5", label: "GPT-5.5" }] },
      claude: { default: "claude-opus-5", options: [{ id: "claude-sonnet-5", label: "Sonnet" }] },
    };
    const retired = { instanceId: "codex", model: "gpt-4-retired" };
    const offered = (candidate: typeof a) => offersModel(catalogs[candidate.instanceId], candidate.model);
    expect([a, b, retired, c].map(offered)).toEqual([true, true, false, false]);
    expect(offersModel({ default: "claude-opus-5", options: [] }, "claude-opus-5")).toBe(true);
    expect(nextRecoveryIndex([retired, b], { tried: tried(d) }, true, offered)).toBe(1);
    // Also for a message still walking a chain edited down to one backup.
    const single = chain(retired), progress = { tried: tried(d, b) };
    expect(checksChainCatalog({}, walksRecoveryChain({}, single, progress.tried), false)).toBe(true);
    expect(nextRecoveryIndex(startupBackups({}, single), progress, true, offered)).toBe(-1);
    expect(checksChainCatalog({}, true, false)).toBe(true);
    expect(checksChainCatalog({ fallback: [] }, true, false)).toBe(true);
    // A bot's own list, a single app-wide backup by position, and a takeover's own list choose as before.
    expect(checksChainCatalog({ fallback: [retired, b] }, true, false)).toBe(false);
    expect(checksChainCatalog({}, walksRecoveryChain({}, chain(retired)), false)).toBe(false);
    expect(checksChainCatalog({}, true, true)).toBe(false);
  });
});

describe("removing backups from automatic recovery", () => {
  const a = { instanceId: "codex", model: "gpt-5.5" }, b = { instanceId: "claude", model: "claude-sonnet-5" };
  const c = { instanceId: "pi", model: "pi-model" }, d = { instanceId: "qwen", model: "qwen3-coder" };
  const named = (...ids: string[]) => (selection: typeof a) => ids.includes(selection.instanceId);
  it("moves the next later backup up when the first one goes, keeping the order", () => {
    expect(withoutRecoveryBackups({ automaticRecovery: { enabled: true, backup: a }, automaticRecoveryLaterBackups: [b, c, d] }, named("codex", "pi")))
      .toEqual({ automaticRecovery: { enabled: true, backup: b }, automaticRecoveryLaterBackups: [d] });
    expect(withoutRecoveryBackups({ automaticRecovery: { enabled: true, backup: a }, automaticRecoveryLaterBackups: [b, c] }, named("claude")))
      .toEqual({ automaticRecovery: { enabled: true, backup: a }, automaticRecoveryLaterBackups: [c] });
  });
  it("turns recovery off once no backup is left", () => {
    expect(withoutRecoveryBackups({ automaticRecovery: { enabled: true, backup: a }, automaticRecoveryLaterBackups: [b] }, named("codex", "claude")))
      .toEqual({ automaticRecovery: { enabled: false }, automaticRecoveryLaterBackups: [] });
    expect(withoutRecoveryBackups({ automaticRecovery: { enabled: true, backup: a } }, named("codex")))
      .toEqual({ automaticRecovery: { enabled: false }, automaticRecoveryLaterBackups: [] });
  });
  it("leaves later backups unused while there is no first one, and changes nothing it does not name", () => {
    expect(withoutRecoveryBackups({ automaticRecovery: { enabled: false }, automaticRecoveryLaterBackups: [b, c] }, named("claude")))
      .toEqual({ automaticRecovery: { enabled: false }, automaticRecoveryLaterBackups: [c] });
    expect(withoutRecoveryBackups({ automaticRecoveryLaterBackups: [b, c] }, named("pi")))
      .toEqual({ automaticRecovery: { enabled: false }, automaticRecoveryLaterBackups: [b] });
    expect(withoutRecoveryBackups({ automaticRecovery: { enabled: true, backup: a }, automaticRecoveryLaterBackups: [b] }, named("pi"))).toBeUndefined();
    expect(withoutRecoveryBackups({}, named("pi"))).toBeUndefined();
  });
  it("saves the change before it applies it, and leaves the config as it was when the save is refused", () => {
    const cfg = { automaticRecovery: { enabled: true, backup: a }, automaticRecoveryLaterBackups: [b, c] };
    expect(() => dropRecoveryBackups(cfg, named("codex"), () => { throw new Error("refused"); })).toThrow("refused");
    expect(cfg).toEqual({ automaticRecovery: { enabled: true, backup: a }, automaticRecoveryLaterBackups: [b, c] });
    const saved: unknown[] = [];
    dropRecoveryBackups(cfg, named("codex"), (recovery) => saved.push(recovery));
    expect(saved).toEqual([{ automaticRecovery: { enabled: true, backup: b }, automaticRecoveryLaterBackups: [c] }]);
    expect(cfg).toEqual(saved[0]);
    dropRecoveryBackups(cfg, named("qwen"), (recovery) => saved.push(recovery));
    expect(saved).toHaveLength(1);
  });
});
