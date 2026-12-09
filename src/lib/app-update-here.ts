import type { LocaleKey } from "@/locales";
import type { AppUpdateAnswer, AppUpdateWay } from "@/types/ogb";
import { t } from "./i18n";

export const APP_ANSWER_TEXT: Partial<Record<AppUpdateAnswer, LocaleKey>> = {
  downloading: "serverUpdate.appDownloading",
  current: "serverUpdate.appCurrent",
  failed: "serverUpdate.appFailed",
  unavailable: "serverUpdate.appUnavailable",
};

export interface AppUpdateHereView {
  subtitle?: string;
  action: "check" | null;
  busy: boolean;
}

export function appUpdateHereView(input: { way: AppUpdateWay | null; answer: AppUpdateAnswer | null; asking: boolean }): AppUpdateHereView {
  if (input.way === "store") return { subtitle: t("serverUpdate.appFromStore"), action: null, busy: false };
  if (input.way === "download") return { subtitle: t("settings.updates.fromPackage"), action: null, busy: false };
  if (input.asking) return { subtitle: t("settings.updates.checking"), action: "check", busy: true };
  const key = input.answer ? APP_ANSWER_TEXT[input.answer] : undefined;
  return { ...(key ? { subtitle: t(key) } : {}), action: "check", busy: false };
}
