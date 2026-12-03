import { z } from "zod";

import { EFFORT_LEVELS } from "../shared/wire.ts";
import { isModelVariant } from "./contracts.ts";

export const defaultModelSelectionSchema = z.object({
  instanceId: z.string().trim().min(1).max(200),
  model: z.string().trim().min(1).max(500),
  effort: z.enum(EFFORT_LEVELS).optional(),
  variant: z.string().refine(isModelVariant, "invalid model variant").optional(),
}).refine((selection) => selection.variant === undefined || selection.effort === undefined,
  "choose either a model variant or an effort level");

type Named = { instanceId: string; model: string };
/** One model in a list of backups: its AI and model, whatever effort or variant it runs with. */
export const selectionKey = (selection: Named): string => `${selection.instanceId}\n${selection.model}`;
/** The list with each model once, where it first appears. */
export function uniqueSelections<T extends Named>(selections: readonly T[]): T[] {
  const seen = new Set<string>();
  return selections.filter((selection) => {
    const key = selectionKey(selection);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Automatic recovery tries at most this many models, the same as a bot's own list of backups. */
export const MAX_RECOVERY_BACKUPS = 5;
export const automaticRecoverySchema = z.object({
  enabled: z.boolean(),
  backup: defaultModelSelectionSchema.optional(),
}).strict().refine((recovery) => !recovery.enabled || recovery.backup !== undefined,
  { message: "Choose a backup model before enabling automatic recovery", path: ["backup"] });
/** The backups tried after `automaticRecovery.backup`, in order. A field of its own: an older Seira reads only
 * `automaticRecovery`, whose schema is strict, and keeps a top-level field it does not know when it saves. */
export const laterRecoveryBackupsSchema = z.array(defaultModelSelectionSchema).max(MAX_RECOVERY_BACKUPS - 1).transform(uniqueSelections);
