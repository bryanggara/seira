import type { MachineCapacityStatus } from "../../shared/machine-capacity-status";

/** A team past twice the bots that work at once gets a note; the server rates it the same way. */
export const NOTE_FROM_TIMES = 2;

export interface CapacityNoteFacts { atOnce: number; count: number }

/** The facts for the note, or null when the computer's size is unknown or the team fits. Never a note built from a guess. */
export function capacityNote(capacity: MachineCapacityStatus | undefined, botsAfter: number): CapacityNoteFacts | null {
  const atOnce = capacity?.botsAtOnce;
  if (atOnce === undefined || !Number.isInteger(atOnce) || atOnce < 1) return null;
  if (!Number.isInteger(botsAfter) || botsAfter <= NOTE_FROM_TIMES * atOnce) return null;
  return { atOnce, count: botsAfter };
}

/** Bots the person sees and counts: hidden helper bots are left out. */
export const countedBots = (bots: ReadonlyArray<{ hidden?: boolean }>): number => bots.filter((bot) => bot.hidden !== true).length;
