// A bot's audience for the department access host (department-access-host.ts): one step that changes it and tells nobody,
// and one step that tells everybody. A member must not read a wider audience before the invite that widened it is saved.
import type { BotVisibility } from "../../shared/wire.ts";
import type { GroupRecord, Store } from "../store.ts";

export interface BotAudienceDeps {
  store(): Pick<Store, "patchBot" | "announceBot" | "groups">;
  /** Sends one room's state to every open stream. */
  group(group: GroupRecord): void;
  /** Sends the department list to every open stream. */
  sections(): void;
  /** Closes the streams of members so each one reads the new audiences when it connects again. */
  audienceChanged(): void;
}

export function createBotAudience(deps: BotAudienceDeps) {
  return {
    /** Changes the bot's audience in memory and saves it. Sends no frame and closes no stream. It throws when the save fails,
     * and the bot can then stay changed in memory (the store changes a bot first and saves second). */
    set(botId: string, visibility: BotVisibility): void {
      deps.store().patchBot(botId, { visibility }, { quiet: true });
    },
    /** Tells the streams and the members about the bots, one time each, with the state the bots have now. Call it only after
     * the change that needs the new audiences is saved. */
    announce(botIds: Iterable<string>): void {
      const ids = new Set(botIds);
      if (!ids.size) return;
      for (const id of ids) deps.store().announceBot(id);
      for (const group of deps.store().groups) {
        if (group.memberIds.some((id) => ids.has(id))) deps.group(group);
      }
      deps.sections();
      deps.audienceChanged();
    },
  };
}
