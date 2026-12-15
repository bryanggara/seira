// @vitest-environment happy-dom
import { act, createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fullContext } from "@/components/settings/settings-index";
import { fullFacts, makeBot } from "@/testing/palette-fixtures";

const fixture = vi.hoisted(() => ({
  dispatch: vi.fn(),
  advanced: true,
  desktop: true,
  phone: false,
  view: "chat",
  access: "edit",
}));

vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return {
    ...original,
    api: vi.fn(async () => ({ hits: [] })),
    useStore: () => ({
      state: {
        ...original.initialState,
        activeView: fixture.view,
        selectedId: "meti",
        bots: [{ ...makeBot("meti", "Meti", [{ threadId: "meti-old", title: "New thread" }]), yourAccess: fixture.access }],
        groups: [],
      },
      dispatch: fixture.dispatch,
    }),
  };
});
vi.mock("@/lib/interface-mode", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/interface-mode")>()), useAdvancedMode: () => fixture.advanced }));
vi.mock("@/lib/palette-facts", () => ({
  usePaletteFacts: () => fullFacts({ phone: fixture.phone, settings: fullContext({ advanced: fixture.advanced, desktop: fixture.desktop }) }),
}));

import { clearToast, getPowerToast } from "@/lib/power";
import { readAdvancedMode, setAdvancedMode } from "@/lib/interface-mode";
import { readSkinChoice } from "@/lib/skins";
import { CommandPalette, openCommandPalette } from "./CommandPalette";
import { useSidebarToggle } from "./sidebar-toggle";

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  localStorage.clear();
  Object.assign(fixture, { advanced: true, desktop: true, phone: false, view: "chat", access: "edit" });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  flushSync(() => root.render(createElement(CommandPalette)));
  flushSync(() => openCommandPalette());
});
afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  clearToast();
  vi.useRealTimers();
  delete (window as unknown as { ogb?: unknown }).ogb;
  vi.clearAllMocks();
});

const input = () => document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
const dialog = () => document.querySelector('[role="dialog"]');

function type(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  flushSync(() => {
    setter.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const press = (key: string) => flushSync(() => input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
const rowIds = () => [...document.querySelectorAll("[data-palette-row]")].map((row) => row.getAttribute("data-palette-row"));
const row = (id: string) => document.querySelector(`[data-palette-row="${id}"]`);
const keysOf = (id: string) => [...(row(id)?.querySelectorAll("[data-palette-keys] kbd") ?? [])].map((key) => key.textContent);

describe("Actions in the command palette", () => {
  it("shows Switch theme first for dark, and Enter switches the theme", () => {
    type("dark");
    expect(rowIds()[0]).toBe("action:switch-theme");
    expect(document.querySelector("[data-palette-section]")!.textContent).toBe("Actions");
    press("Enter");
    expect(dialog()).toBeNull();
    expect(["midnight", "daylight"]).toContain(readSkinChoice());
  });

  it("shows the Pair a phone action as the first row of the palette, and Enter opens the pairing block", () => {
    type("pair phone");
    expect(rowIds()[0]).toBe("action:pair-phone");
    press("Enter");
    expect(fixture.dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "toggleAppSettings", open: true, section: "phone", anchor: "pair" }));
    expect(dialog()).toBeNull();
  });

  it("starts a thread with the open bot", () => {
    type("new thread");
    expect(row("action:new-thread")!.textContent).toContain("New thread with Meti");
    flushSync(() => (row("action:new-thread") as HTMLElement).click());
    expect(fixture.dispatch).toHaveBeenCalledWith({ type: "newTask", botId: "meti" });
  });

  it("keeps an old thread titled New thread above New thread with the open bot", () => {
    type("new thread");
    const ids = rowIds();
    expect(ids).toContain("thread:meti-old");
    expect(ids.indexOf("thread:meti-old")).toBeLessThan(ids.indexOf("action:new-thread"));
  });

  it("hides New thread for a view-only bot", () => {
    fixture.access = "view";
    type("new thread");
    expect(row("action:new-thread")).toBeNull();
  });

  it("shows Ctrl+N and Ctrl+, in the desktop app and none of them on the web", () => {
    type("new bot");
    expect(keysOf("action:new-bot")).toEqual(["Ctrl", "N"]);
    type("open settings");
    expect(keysOf("action:open-settings")).toEqual(["Ctrl", ","]);
    fixture.desktop = false;
    type("new bo");
    type("new bot");
    expect(row("action:new-bot")).not.toBeNull();
    expect(keysOf("action:new-bot")).toEqual([]);
    type("open settings");
    expect(row("action:open-settings")).not.toBeNull();
    expect(keysOf("action:open-settings")).toEqual([]);
  });

  it("shows Collapse the sidebar with its key only while the sidebar takes it", async () => {
    const side = createRoot(document.body.appendChild(document.createElement("div")));
    const Side = ({ enabled }: { enabled: boolean }) => { useSidebarToggle("comfortable", enabled); return null; };
    await act(async () => side.render(createElement(Side, { enabled: false })));
    type("sidebar");
    expect(row("action:toggle-sidebar")).toBeNull();
    await act(async () => side.render(createElement(Side, { enabled: true })));
    expect(keysOf("action:toggle-sidebar")).toEqual(["Ctrl", "\\"]);
    await act(async () => side.unmount());
  });

  it("names an action row with its section and its keys for a screen reader", () => {
    type("new bot");
    expect(row("action:new-bot")?.getAttribute("aria-label")).toBe("Create a new bot, Actions, Control N");
    fixture.desktop = false;
    type("new bo");
    type("new bot");
    expect(row("action:new-bot")?.getAttribute("aria-label")).toBe("Create a new bot, Actions");
  });

  it("shows ⌘ in place of Ctrl on a Mac", () => {
    (window as unknown as { ogb: { platform: string } }).ogb = { platform: "darwin" };
    type("new bot");
    expect(keysOf("action:new-bot")).toEqual(["⌘", "N"]);
  });

  it("shows no key on a phone browser, and the row still runs", () => {
    fixture.desktop = false;
    fixture.phone = true;
    type("find in conversation");
    expect(row("action:find")).not.toBeNull();
    expect(keysOf("action:find")).toEqual([]);
    type("keyboard shortcuts");
    flushSync(() => (row("action:shortcuts") as HTMLElement).click());
    expect(fixture.dispatch).toHaveBeenCalledWith({ type: "toggleShortcuts", open: true });
  });

  it("shows N for New todo on the Board only", () => {
    type("new todo");
    expect(keysOf("action:new-todo")).toEqual([]);
    fixture.view = "board";
    type("new tod");
    type("new todo");
    expect(keysOf("action:new-todo")).toEqual(["N"]);
  });

  it("shows an Undo toast for 8 seconds when the mode changes, and Undo puts the mode back", () => {
    vi.useFakeTimers();
    setAdvancedMode(true);
    type("simple mode");
    expect(rowIds()[0]).toBe("action:switch-mode");
    press("Enter");
    expect(dialog()).toBeNull();
    expect(readAdvancedMode()).toBe(false);
    const toast = getPowerToast();
    expect(toast?.text).toBe("Switched to Simple mode");
    expect(toast?.actions.map((one) => one.label)).toEqual(["Undo"]);
    vi.advanceTimersByTime(7999);
    expect(getPowerToast()).not.toBeNull();
    toast!.actions[0]!.run();
    expect(readAdvancedMode()).toBe(true);
    expect(getPowerToast()).toBeNull();
  });
});

describe("Ctrl+Shift+K", () => {
  it("does not open or close the palette, and the page keeps the key", () => {
    press("Escape");
    expect(dialog()).toBeNull();
    const event = new KeyboardEvent("keydown", { key: "K", code: "KeyK", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
    flushSync(() => { window.dispatchEvent(event); });
    expect(dialog()).toBeNull();
    expect(event.defaultPrevented).toBe(false);
  });
});
