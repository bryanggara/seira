import { beforeEach, expect, it } from "vitest";
import { appUpdateHereView } from "./app-update-here";
import { setLocale, t } from "./i18n";

beforeEach(() => setLocale("en"));

it("a store build names the store and has no button", () => {
  expect(appUpdateHereView({ way: "store", answer: null, asking: false })).toEqual({ subtitle: t("serverUpdate.appFromStore"), action: null, busy: false });
});

it("a download build says updates come with the package and has no button", () => {
  expect(appUpdateHereView({ way: "download", answer: "current", asking: true })).toEqual({ subtitle: t("settings.updates.fromPackage"), action: null, busy: false });
});

it("asking disables the button and says checking", () => {
  expect(appUpdateHereView({ way: "self", answer: null, asking: true })).toEqual({ subtitle: t("settings.updates.checking"), action: "check", busy: true });
});

it.each([
  ["downloading", "serverUpdate.appDownloading"],
  ["current", "serverUpdate.appCurrent"],
  ["failed", "serverUpdate.appFailed"],
  ["unavailable", "serverUpdate.appUnavailable"],
] as const)("answer %s shows its text and keeps the button", (answer, key) => {
  expect(appUpdateHereView({ way: "self", answer, asking: false })).toEqual({ subtitle: t(key), action: "check", busy: false });
});

it("an answer with no text and an unknown way keep a ready button", () => {
  expect(appUpdateHereView({ way: null, answer: "installing", asking: false })).toEqual({ action: "check", busy: false });
  expect(appUpdateHereView({ way: null, answer: null, asking: false })).toEqual({ action: "check", busy: false });
});
