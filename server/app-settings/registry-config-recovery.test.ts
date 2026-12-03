import { describe, expect, it } from "vitest";

import type { AppConfig } from "../config.ts";
import { configEntries } from "./registry-config.ts";
import type { SettingEntry, WritableSpec } from "./registry.ts";

type Entry = { current(): unknown; describe(value: unknown): { change: string } | { refusal: string } };
const says = (setting: Entry, value: unknown) => setting.describe(value);

function entry(cfg: Partial<AppConfig>, id: string): Entry {
  const deps = { cfg: () => cfg as AppConfig } as unknown as Parameters<typeof configEntries>[0];
  const entries = configEntries(deps, (spec: WritableSpec) => spec as unknown as SettingEntry);
  return entries.find((candidate) => candidate.id === id) as unknown as Entry;
}

describe("the Automatic recovery settings", () => {
  const backup = { instanceId: "qwen", model: "qwen3-coder" }, later = [{ instanceId: "claude", model: "claude-sonnet-5" }, { instanceId: "pi", model: "pi-model" }];

  it("reads the first backup and the later ones as separate settings", () => {
    const cfg = { automaticRecovery: { enabled: true, backup }, automaticRecoveryLaterBackups: later };
    expect(entry(cfg, "ai.backupModel").current()).toEqual({ enabled: true, backup });
    expect(entry(cfg, "ai.laterBackupModels").current()).toEqual(later);
    expect(entry({}, "ai.backupModel").current()).toEqual({ enabled: false });
    expect(entry({}, "ai.laterBackupModels").current()).toEqual([]);
  });

  it("says the backup is tried first and the later ones after it, in order", () => {
    expect(says(entry({}, "ai.backupModel"), { enabled: true, backup })).toEqual({ change: expect.stringMatching(/qwen \/ qwen3-coder first, then any later backup models/) });
    expect(says(entry({}, "ai.backupModel"), { enabled: false })).toEqual({ change: "Turn off automatic recovery" });
    expect(says(entry({}, "ai.laterBackupModels"), later)).toEqual({ change: "After the backup model, Automatic recovery tries claude / claude-sonnet-5, then pi / pi-model" });
    expect(says(entry({}, "ai.laterBackupModels"), [])).toEqual({ change: "Automatic recovery tries only the backup model" });
  });
});
