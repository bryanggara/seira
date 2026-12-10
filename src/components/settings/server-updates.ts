import type { SettingsContext } from "./settings-index";
import type { SettingsPlace } from "./settings-place";

export function serverUpdatesShown(place: SettingsPlace, ctx: SettingsContext): boolean {
  return place.kind === "server" && !ctx.client && !window.ogb?.updater;
}
