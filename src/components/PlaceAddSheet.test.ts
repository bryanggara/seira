// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { suggestedLocalName } from "@/lib/places";

vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("./cloud-buy/CloudMascotScene", () => ({ CloudMascotScene: () => null }));
const { ConnectServerFromMenu, NewLocalFromMenu, PlaceAddSheet, RailSheet } = await import("./PlaceAddSheet");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root | null = null, ask: (() => void) | null = null, askConnect: (() => void) | null = null;
type Made = { outcome: "made"; id: string } | { outcome: "name" | "taken" | "full" | "unavailable" | "failed" };
const create = vi.fn(async (_name: string, _color: unknown): Promise<Made> => ({ outcome: "made", id: "work" }));
const places = vi.fn(async () => ({ places: [], add: { cloud: false, link: false, address: false } }));
beforeEach(() => {
  setLocale("en");
  vi.clearAllMocks();
  Object.assign(window, { ogb: { workspaces: { places, onChanged: () => () => {},
    local: { create, edit: vi.fn(), remove: vi.fn() }, onNewLocal: (callback: () => void) => { ask = callback; return () => { ask = null; }; },
    onConnectServer: (callback: () => void) => { askConnect = callback; return () => { askConnect = null; }; }, probe: vi.fn(async () => ({ outcome: "problem", problem: "unreachable", host: "" })) } } });
  host = document.createElement("div"); document.body.append(host);
});
afterEach(async () => { await act(async () => root?.unmount()); root = null; host.remove(); document.body.innerHTML = ""; });

it("a new workspace's first names: Work, Personal, then Workspace 2, 3 and on, whichever no place has", () => {
  expect(suggestedLocalName([])).toBe("Work");
  expect(suggestedLocalName(["work"])).toBe("Personal");
  expect(suggestedLocalName(["Work", "Personal", "Workspace 2"])).toBe("Workspace 3");
});

it("the Server menu's New workspace on this computer opens the same step on this computer's own page, where no rail stands yet", async () => {
  root = createRoot(host);
  await act(async () => { root!.render(createElement(NewLocalFromMenu)); });
  expect(document.querySelector("[data-place-add-sheet]")).toBeNull();
  await act(async () => { ask!(); });
  const form = document.querySelector('[data-place-add="local"]')!;
  expect(form.querySelector<HTMLInputElement>("[data-local-name]")!.value).toBe("Work");
  await act(async () => { (form as HTMLFormElement).requestSubmit(); for (let i = 0; i < 4; i++) await Promise.resolve(); });
  expect(create.mock.calls).toEqual([["Work", "blue"]]);
  expect(document.querySelector("[data-place-add-sheet]"), "made: main opens it, and the rail appears with two places").toBeNull();
  await act(async () => { ask!(); });
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(document.querySelector("[data-place-add-sheet]"), "Escape: no dead end").toBeNull();
});

it("Create that main can't do keeps the sheet open and says why in it: this computer is full, it can't take one now, or try again", async () => {
  root = createRoot(host);
  await act(async () => { root!.render(createElement(NewLocalFromMenu)); });
  await act(async () => { ask!(); });
  const form = document.querySelector<HTMLFormElement>('[data-place-add="local"]')!;
  const said = async (answer: () => Promise<Made>) => {
    create.mockImplementationOnce(answer);
    await act(async () => { form.requestSubmit(); for (let i = 0; i < 4; i++) await Promise.resolve(); });
    expect(document.querySelector("[data-place-add-sheet]"), "the sheet stays open").not.toBeNull();
    return document.querySelector("[data-local-problem]")?.textContent;
  };
  expect(await said(async () => ({ outcome: "full" }))).toBe("This computer has as many places as it can hold. Remove one, then try again.");
  expect(places).not.toHaveBeenCalled();
  expect(await said(async () => ({ outcome: "unavailable" }))).toBe("You can't add a place on this computer now. Choose another kind of place.");
  expect(places, "main's choices read again").toHaveBeenCalledTimes(1);
  expect(await said(async () => { throw new Error("gone"); })).toBe("That didn't work. Try again in a moment.");
  expect(create).toHaveBeenCalledTimes(3);
});

it("the Server menu's Connect to a server… opens the sheet that takes a link, or an address and a code", async () => {
  root = createRoot(host);
  await act(async () => { root!.render(createElement(ConnectServerFromMenu)); });
  expect(document.querySelector("[data-place-add-sheet]")).toBeNull();
  await act(async () => { askConnect!(); });
  expect(document.querySelector('[data-place-add="own-server"] [data-own-server-link]')).not.toBeNull();
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(document.querySelector("[data-place-add-sheet]"), "Escape: no dead end").toBeNull();
});

it("a parent re-render with a new onClose keeps focus inside the sheet instead of handing it back to the opener", async () => {
  const opener = document.createElement("button"); document.body.append(opener); opener.focus();
  const sheet = (onClose: () => void) => createElement(RailSheet, { focusKey: "server", onClose, children: [createElement("button", { key: "a" }, "A"), createElement("button", { key: "b", "data-second": "" }, "B")] });
  root = createRoot(host);
  await act(async () => { root!.render(sheet(() => {})); });
  const second = document.querySelector<HTMLButtonElement>("[data-second]")!;
  second.focus();
  await act(async () => { root!.render(sheet(() => {})); });
  expect(document.activeElement).toBe(second);
  await act(async () => { root!.render(createElement("div")); });
  expect(document.activeElement, "closing still returns focus to the opener").toBe(opener);
});

it("the server view offers Install on my server only where the desktop bridge exists", async () => {
  root = createRoot(host);
  const open = async () => { await act(async () => { root!.render(createElement(PlaceAddSheet, { choices: { cloud: false, link: true, address: false }, onClose: () => {} })); }); };
  await open();
  expect(document.querySelector("[data-own-server-install]"), "no bridge, no link").toBeNull();
  await act(async () => root?.unmount());
  root = createRoot(host);
  (window as { ogb?: { serverInstall?: unknown } }).ogb!.serverInstall = { info: async () => ({ agent: false }), onEvent: () => () => {}, cancel: async () => true };
  await open();
  const link = document.querySelector<HTMLButtonElement>("[data-own-server-install]");
  expect(link?.textContent).toBe("Install on my server");
  await act(async () => { link!.click(); });
  expect(document.querySelector('[data-server-install="form"]')).not.toBeNull();
});

const typeInto = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const openConnect = async (probe: (address: string, code: string) => Promise<unknown>) => {
  const openExternal = vi.fn(async () => true);
  Object.assign((window as { ogb?: Record<string, unknown> }).ogb!, { openExternal });
  (window as { ogb: { workspaces: { probe: unknown } } }).ogb.workspaces.probe = probe;
  root = createRoot(host);
  await act(async () => { root!.render(createElement(PlaceAddSheet, { choices: { cloud: false, link: true, address: false }, onClose: () => {} })); });
  return openExternal;
};
const enterEmailCode = async (address: string) => {
  await typeInto(document.querySelector<HTMLInputElement>("[data-own-server-link]")!, address);
  await typeInto(document.querySelector<HTMLInputElement>("[data-own-server-code]")!, "1234 5678");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

it("an emailed code with an explicit https address opens that origin's sign-in page, never carrying the code", async () => {
  const openExternal = await openConnect(async () => ({ outcome: "problem", problem: "emailCode" }));
  await enterEmailCode("https://seira.example.com/pair?email=bob%40example.com");
  const hint = document.querySelector("[data-connect-email-sign-in]")!;
  expect(hint.textContent).toContain("in your browser");
  await act(async () => { hint.querySelector("button")!.click(); });
  expect(openExternal).toHaveBeenCalledWith("https://seira.example.com/pair?email=bob%40example.com");
  expect(JSON.stringify(openExternal.mock.calls)).not.toMatch(/1234|5678/);
});

it("a 12-character pairing code shows no email sign-in hint and no button", async () => {
  await openConnect(async () => ({ outcome: "problem", problem: "emailCode" }));
  await typeInto(document.querySelector<HTMLInputElement>("[data-own-server-link]")!, "https://seira.example.com");
  await typeInto(document.querySelector<HTMLInputElement>("[data-own-server-code]")!, "ABCD-EFGH-JKLM");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(document.querySelector("[data-connect-email-sign-in]")).toBeNull();
  expect(document.querySelector("[data-connect-email-sign-in] button")).toBeNull();
});

it("an emailed code with an explicit private http address keeps that origin; a public http address shows no button", async () => {
  const openExternal = await openConnect(async () => ({ outcome: "problem", problem: "emailCode" }));
  await enterEmailCode("http://192.168.1.20:8799");
  await act(async () => { document.querySelector<HTMLButtonElement>("[data-connect-email-sign-in] button")!.click(); });
  expect(openExternal).toHaveBeenCalledWith("http://192.168.1.20:8799/pair");
  await typeInto(document.querySelector<HTMLInputElement>("[data-own-server-link]")!, "http://seira.example.com");
  expect(document.querySelector("[data-connect-email-sign-in] button")).toBeNull();
});

it("an emailed code with an address without a scheme opens the origin the probe confirmed, and shows no button when none is confirmed", async () => {
  const seen: string[][] = [];
  const confirmed = await openConnect(async (address, code) => {
    seen.push([address, code]);
    return code ? { outcome: "problem", problem: "emailCode" } : { outcome: "found", origin: "http://192.168.1.20:8799", label: "x", version: null, transport: "private-http", code: null, credential: null };
  });
  await enterEmailCode("192.168.1.20:8799");
  await act(async () => { document.querySelector<HTMLButtonElement>("[data-connect-email-sign-in] button")!.click(); });
  expect(confirmed).toHaveBeenCalledWith("http://192.168.1.20:8799/pair");
  expect(seen.some(([, code]) => code === "")).toBe(true);
  await act(async () => root?.unmount()); root = null; document.body.innerHTML = ""; host = document.createElement("div"); document.body.append(host);
  await openConnect(async (_address, code) => code ? { outcome: "problem", problem: "emailCode" } : { outcome: "problem", problem: "unreachable", host: "" });
  await enterEmailCode("192.168.1.20:8799");
  expect(document.querySelector("[data-connect-email-sign-in]")!.textContent).toContain("in your browser");
  expect(document.querySelector("[data-connect-email-sign-in] button")).toBeNull();
});
