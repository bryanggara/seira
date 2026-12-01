// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { fullContext } from "../settings-index";
import { SettingsShellContext, type SettingsShell } from "../settings-shell";

vi.mock("../../PeopleSection", () => ({ PeopleSection: () => createElement("div", { "data-people-section": "" }) }));
vi.mock("../../bot-access/AccessOverview", () => ({ AccessOverview: () => null }));
const { PeoplePage } = await import("./DataPages");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root | null = null;
beforeEach(() => { setLocale("en"); host = document.createElement("div"); document.body.append(host); });
afterEach(async () => { await act(async () => root?.unmount()); root = null; host.remove(); });

async function show(over: Parameters<typeof fullContext>[0]) {
  const shell = { ctx: fullContext(over) } as unknown as SettingsShell;
  root = createRoot(host);
  await act(async () => { root!.render(createElement(SettingsShellContext.Provider, { value: shell }, createElement(PeoplePage))); });
}

it("AC-E1 shows the members block on a connected server's page in the desktop window", async () => {
  await show({ desktop: true, here: false, admin: true, cloud: false });
  expect(host.querySelector("[data-people-section]")).not.toBeNull();
});

const shareState = vi.hoisted(() => ({ value: { enabled: false, state: "off", address: null } as Record<string, unknown> | null }));
vi.mock("@/lib/share-computer", async (original) => ({
  ...(await original<typeof import("@/lib/share-computer")>()),
  useShareComputer: () => ({ share: shareState.value, busy: false, start: async () => undefined, stop: async () => undefined, requestCode: async () => undefined, verifyCode: async () => undefined }),
}));

it("AC-01 shows the Share card and no members block on the desktop app's own computer while sharing is off", async () => {
  shareState.value = { enabled: false, state: "off", address: null };
  await show({ desktop: true, here: true, admin: true, cloud: false });
  expect(host.querySelector("[data-share-on]")).not.toBeNull();
  expect(host.querySelector("[data-people-section]")).toBeNull();
});

it("AC-12 says that access stops while the computer sleeps or the app is closed", async () => {
  shareState.value = { enabled: false, state: "off", address: null };
  await show({ desktop: true, here: true, admin: true, cloud: false });
  expect(host.textContent).toContain("Access stops while this computer sleeps or the app is closed.");
});

it("says that invited people use only the bots shared with them and ask before they change anything", async () => {
  shareState.value = { enabled: true, state: "on", address: "https://c-abc.seira.run" };
  await show({ desktop: true, here: true, admin: true, cloud: false });
  expect(host.querySelector("[data-settings-block=\"share\"]")?.textContent).toContain("People you invite use only the bots you share with them, and they ask before they change anything on this computer.");
});

it("AC-04 shows the address and the members block while sharing is on", async () => {
  shareState.value = { enabled: true, state: "on", address: "https://c-abc.seira.run" };
  await show({ desktop: true, here: true, admin: true, cloud: false });
  expect(host.querySelector("[data-share-address]")?.textContent).toBe("https://c-abc.seira.run");
  expect(host.querySelector("[data-share-off]")).not.toBeNull();
  expect(host.querySelector("[data-people-section]")).not.toBeNull();
});

it("AC-02 asks for the account email and a code when sharing needs an account", async () => {
  shareState.value = { enabled: false, state: "needs-account", address: null };
  await show({ desktop: true, here: true, admin: true, cloud: false });
  expect(host.querySelector("[data-share-account]")).not.toBeNull();
  expect(host.querySelector("[data-share-send]")).not.toBeNull();
});

it("shows a plain sentence, with no technical word, when the phone connection is busy", async () => {
  shareState.value = { enabled: false, state: "error", address: null, problem: "phone" };
  await show({ desktop: true, here: true, admin: true, cloud: false });
  expect(host.querySelector("[data-share-problem]")?.textContent).toBe("Phone access is using the connection. Turn it off, then turn on sharing.");
});
