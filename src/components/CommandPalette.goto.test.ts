// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fullContext } from "@/components/settings/settings-index";
import { fullFacts, makeBot, makeRoom } from "@/testing/palette-fixtures";

const fixture = vi.hoisted(() => ({
  dispatch: vi.fn(),
  advanced: true,
  bots: [] as unknown[],
  groups: [] as unknown[],
  hits: [] as unknown[],
}));

vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return {
    ...original,
    api: vi.fn(async () => ({ hits: fixture.hits })),
    useStore: () => ({ state: { ...original.initialState, bots: fixture.bots, groups: fixture.groups }, dispatch: fixture.dispatch }),
  };
});
vi.mock("@/lib/interface-mode", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/interface-mode")>()), useAdvancedMode: () => fixture.advanced }));
vi.mock("@/lib/palette-facts", () => ({
  usePaletteFacts: () => fullFacts({ settings: fullContext({ advanced: fixture.advanced }) }),
}));

import { CommandPalette, openCommandPalette } from "./CommandPalette";

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  localStorage.clear();
  fixture.advanced = true;
  fixture.bots = [makeBot("meti", "Meti"), makeBot("atlas", "Atlas", [{ threadId: "t1", title: "Export notes", updatedAt: 5 }])];
  fixture.groups = [makeRoom("launch", "Launch")];
  fixture.hits = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  flushSync(() => root.render(createElement(CommandPalette)));
  flushSync(() => openCommandPalette());
});
afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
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
const sectionIds = () => [...document.querySelectorAll("[data-palette-section]")].map((head) => head.textContent);

describe("Go to in the command palette", () => {
  it("shows Go to with Board first for kanban, and Enter runs the Board page action", () => {
    type("kanban");
    expect(sectionIds()[0]).toBe("Go to");
    expect(rowIds()[0]).toBe("place:sidebar.board");
    press("Enter");
    expect(fixture.dispatch).toHaveBeenCalledWith({ type: "showBoard" });
    expect(dialog()).toBeNull();
  });

  it("opens a setting on its page and closes the palette", () => {
    type("theme");
    expect(rowIds()[0]).toBe("setting:theme");
    expect(document.querySelector('[data-palette-row="setting:theme"]')!.textContent).toBe("Settings → Appearance → Theme");
    press("Enter");
    expect(fixture.dispatch).toHaveBeenCalledWith({ type: "toggleAppSettings", open: true, section: "appearance", anchor: "look" });
    expect(dialog()).toBeNull();
  });

  it("opens another place and puts the spotlight on it", () => {
    type("add a folder");
    expect(rowIds()[0]).toBe("place:files.add");
    press("Enter");
    expect(fixture.dispatch.mock.calls.map((call) => call[0])).toEqual([{ type: "showFiles" }, { type: "lookForPlace", id: "files.add" }]);
  });

  it("shows the steps of a place that Simple has no button for, and Esc goes back to the list before it closes", () => {
    fixture.advanced = false;
    flushSync(() => root.render(createElement(CommandPalette)));
    type("model");
    expect(rowIds()[0]).toBe("place:chat.model");
    press("Enter");
    const steps = document.querySelector("[data-palette-steps]");
    expect(steps?.textContent).toContain("Model");
    expect(steps?.textContent).toContain("Details");
    expect(fixture.dispatch).not.toHaveBeenCalled();
    expect(dialog()).not.toBeNull();
    expect(document.querySelector("[data-palette-row]")).toBeNull();
    press("Escape");
    expect(document.querySelector("[data-palette-steps]")).toBeNull();
    expect(rowIds()[0]).toBe("place:chat.model");
    expect(dialog()).not.toBeNull();
    press("Escape");
    expect(dialog()).toBeNull();
  });

  it("still lists bots, group chats, threads and messages", async () => {
    fixture.hits = [{ name: "Atlas", threadId: "t1", messageId: "m1", role: "user", kind: "text", at: 1, snippet: "export it", matchStart: 0, matchLength: 6 }];
    type("export");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(rowIds()).toContain("thread:t1");
    expect(rowIds()).toContain("message:t1:m1");
    expect(sectionIds().at(-1)).toBe("Messages");
    type("meti");
    expect(rowIds()[0]).toBe("bot:meti");
    expect(sectionIds()[0]).toBe("Bots & people");
    type("launch");
    expect(rowIds()[0]).toBe("room:launch");
    expect(sectionIds()[0]).toBe("Threads & group chats");
  });

  it("lists Suggested and recent threads when nothing is typed, and no bots or group chats", () => {
    expect(sectionIds()).toEqual(["Suggested", "Recent threads"]);
    expect(rowIds()).toEqual(["action:new-todo", "place:sidebar.inbox", "place:sidebar.board", "action:switch-theme", "thread:t1"]);
  });

  it("puts a row picked lately first inside its tier", () => {
    fixture.bots = [makeBot("a", "Note a"), makeBot("b", "Note b")];
    type("note");
    expect(rowIds().slice(0, 2)).toEqual(["bot:a", "bot:b"]);
    localStorage.setItem("palette.recent", JSON.stringify(["bot:b"]));
    press("Escape");
    flushSync(() => openCommandPalette());
    type("note");
    expect(rowIds().slice(0, 2)).toEqual(["bot:b", "bot:a"]);
  });

  it("records the pick of a row on Enter", () => {
    type("kanban");
    press("Enter");
    expect(JSON.parse(localStorage.getItem("palette.recent")!)).toEqual(["place:sidebar.board"]);
  });

  it("does not open a row on the Enter of an input method", () => {
    type("kanban");
    flushSync(() => input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true })));
    expect(fixture.dispatch).not.toHaveBeenCalled();
  });
});
