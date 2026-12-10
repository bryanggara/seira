// @vitest-environment happy-dom
import { act, createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fullContext } from "@/components/settings/settings-index";
import { fullFacts, makeBot } from "@/testing/palette-fixtures";

const fixture = vi.hoisted(() => ({
  dispatch: vi.fn(),
  access: "edit",
  threaded: true,
  messages: true,
  view: "chat",
  write: true as boolean | null,
  otherThread: false,
  serverApi: vi.fn(async (path: string, _init?: RequestInit): Promise<unknown> => (path.startsWith("/api/whiteboards") ? { whiteboards: [] } : {})),
}));

vi.mock("@/state/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/state/api")>()), api: fixture.serverApi }));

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
        instances: [{ instanceId: "claude", models: { options: [{ id: "fake", label: "Claude Fake" }] } }],
        bots: [{
          ...makeBot("meti", "Meti", fixture.threaded ? [{ threadId: "meti-main", title: "Ctrl+K analysis" }, ...(fixture.otherThread ? [{ threadId: "meti-old", title: "Old notes" }] : [])] : []),
          yourAccess: fixture.access,
          messages: fixture.messages ? [{ id: "m1", role: "user", text: "hi" }] : [],
        }],
        groups: [],
      },
      dispatch: fixture.dispatch,
    }),
  };
});
vi.mock("@/lib/cloud-guest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/cloud-guest")>()),
  useCanWriteIn: (_threadId: string, level?: string) => (level === "view" ? false : fixture.write),
}));
vi.mock("@/lib/interface-mode", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/interface-mode")>()), useAdvancedMode: () => true }));
vi.mock("@/lib/palette-facts", () => ({ usePaletteFacts: () => fullFacts({ settings: fullContext({ advanced: true, desktop: true }) }) }));

import { clearToast, getPowerToast } from "@/lib/power";
import { flushPendingFresh, hasPendingFresh } from "@/lib/pending-fresh";
import { initialState, reducer, type Action, type AppState } from "@/state/store";
import { CommandPalette, openCommandPalette } from "./CommandPalette";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const render = () => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  flushSync(() => root.render(createElement(CommandPalette)));
  flushSync(() => openCommandPalette());
};
beforeEach(() => {
  localStorage.clear();
  Object.assign(fixture, { access: "edit", threaded: true, messages: true, view: "chat", write: true, otherThread: false });
  render();
});
afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  clearToast();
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
const heads = () => [...document.querySelectorAll("[data-palette-section]")].map((head) => head.textContent);
const reopen = () => {
  flushSync(() => root.unmount());
  host.remove();
  render();
};

describe("This chat in the empty palette", () => {
  it("comes first, then Suggested, with at most four rows, and lists no bots", () => {
    expect(heads()).toEqual(["This chat · Meti", "Suggested"]);
    const ids = rowIds();
    expect(ids.slice(0, 4)).toEqual(["action:chat-model", "action:chat-fresh", "action:chat-screen", "action:chat-settings"]);
    expect(ids.slice(4)).toEqual(["action:new-thread", "action:new-todo", "place:sidebar.inbox", "place:sidebar.board", "action:switch-theme"]);
    expect(ids.some((id) => id!.startsWith("bot:"))).toBe(false);
  });

  it("shows the current model on the Change model row", () => {
    expect(row("action:chat-model")!.querySelector("[data-palette-value]")!.textContent).toBe("Claude Fake");
  });

  it("shows what is open in the search box", () => {
    expect(document.querySelector("[data-palette-scope]")!.textContent).toBe("Meti · Ctrl+K analysis");
  });

  it("shows only the bot name when the thread has no saved title", () => {
    fixture.threaded = false;
    reopen();
    expect(document.querySelector("[data-palette-scope]")!.textContent).toBe("Meti");
    type("archive");
    expect(row("action:chat-archive")).toBeNull();
  });
});

describe("the rows of This chat", () => {
  it("opens the model settings for Change model, in place of the page row", () => {
    type("change model");
    expect(rowIds()[0]).toBe("action:chat-model");
    expect(row("place:chat.model")).toBeNull();
    press("Enter");
    expect(fixture.dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "toggleSettings", open: true, section: "model" }));
    expect(dialog()).toBeNull();
  });

  it("closes the palette on Archive thread, shows Archived with Undo, and Undo puts the thread back", () => {
    type("archive");
    expect(heads()[0]).toBe("This chat · Meti");
    expect(rowIds()[0]).toBe("action:chat-archive");
    press("Enter");
    expect(dialog()).toBeNull();
    expect(fixture.dispatch).toHaveBeenCalledWith({ type: "updateTask", botId: "meti", threadId: "meti-main", patch: { archivedAt: expect.any(Number) } });
    const toast = getPowerToast()!;
    expect(toast.text).toBe("Archived “Ctrl+K analysis”");
    toast.actions[0]!.run();
    expect(fixture.dispatch).toHaveBeenLastCalledWith({ type: "updateTask", botId: "meti", threadId: "meti-main", patch: { archivedAt: null } });
    expect(getPowerToast()).toBeNull();
  });

  it("puts Start fresh in place of the page row, and only when the chat has something to clear", () => {
    type("start fresh");
    expect(rowIds()[0]).toBe("action:chat-fresh");
    expect(row("place:chat.start-fresh")).toBeNull();
    fixture.messages = false;
    reopen();
    type("start fresh");
    expect(row("action:chat-fresh")).toBeNull();
    expect(row("place:chat.start-fresh")).not.toBeNull();
  });

  it("pins the thread", () => {
    type("pin");
    expect(rowIds()[0]).toBe("action:chat-pin");
    press("Enter");
    expect(fixture.dispatch).toHaveBeenCalledWith({ type: "updateTask", botId: "meti", threadId: "meti-main", patch: { pinned: true } });
  });

});

describe("Rename thread", () => {
  const renames = () => fixture.dispatch.mock.calls.map(([action]) => action as Action).filter((action) => action.type === "renameTask");

  it("asks for the new title in the palette box and renames only the open thread", () => {
    fixture.otherThread = true;
    reopen();
    type("rename");
    press("Enter");
    expect(dialog()).not.toBeNull();
    expect(input().hasAttribute("data-palette-edit")).toBe(true);
    expect(input().value).toBe("Ctrl+K analysis");
    expect(input().getAttribute("aria-label")).toBe("Rename thread");
    expect(rowIds()).toEqual([]);
    type("Palette plan");
    press("Enter");
    expect(dialog()).toBeNull();
    expect(renames()).toEqual([{ type: "renameTask", botId: "meti", threadId: "meti-main", title: "Palette plan" }]);

    const before: AppState = { ...initialState, bots: [{ ...makeBot("meti", "Meti", [{ threadId: "meti-main", title: "Ctrl+K analysis" }, { threadId: "meti-old", title: "Old notes" }]) }] };
    const after = fixture.dispatch.mock.calls.reduce((state, [action]) => reducer(state, action as Action), before);
    const meti = after.bots.find((bot) => bot.id === "meti")!;
    expect(meti.name).toBe("Meti");
    expect(meti.tasks!.map((task) => [task.threadId, task.title])).toEqual([["meti-main", "Palette plan"], ["meti-old", "Old notes"]]);
  });

  it("goes back to the list on Escape, and renames nothing", () => {
    type("rename");
    press("Enter");
    type("Something else");
    press("Escape");
    expect(dialog()).not.toBeNull();
    expect(input().hasAttribute("data-palette-edit")).toBe(false);
    expect(input().value).toBe("rename");
    expect(row("action:chat-rename")).not.toBeNull();
    expect(renames()).toEqual([]);
  });

  const click = (element: Element | null) => flushSync(() => (element as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true })));
  const editButton = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("[data-palette-edit-actions] button")].find((button) => button.textContent === name) ?? null;

  it("takes a pointer: a click opens the edit step with focus in the field, Save renames", () => {
    type("rename");
    click(row("action:chat-rename"));
    expect(input().hasAttribute("data-palette-edit")).toBe(true);
    expect(document.activeElement).toBe(input());
    expect(editButton("Back")).not.toBeNull();
    type("Palette plan");
    click(editButton("Save"));
    expect(dialog()).toBeNull();
    expect(renames()).toEqual([{ type: "renameTask", botId: "meti", threadId: "meti-main", title: "Palette plan" }]);
  });

  it("takes a pointer: Back returns to the list with focus in the field and renames nothing", () => {
    type("rename");
    click(row("action:chat-rename"));
    type("Something else");
    click(editButton("Back"));
    expect(dialog()).not.toBeNull();
    expect(input().hasAttribute("data-palette-edit")).toBe(false);
    expect(document.activeElement).toBe(input());
    expect(input().value).toBe("rename");
    expect(row("action:chat-rename")).not.toBeNull();
    expect(editButton("Save")).toBeNull();
    expect(renames()).toEqual([]);
  });

  const keyOn = (element: Element | null, key: string) => flushSync(() => element!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));

  it("keeps the button action: Enter on the focused Back button cancels and renames nothing", () => {
    type("rename");
    click(row("action:chat-rename"));
    type("Something else");
    const back = editButton("Back")!;
    back.focus();
    keyOn(back, "Enter");
    expect(dialog()).not.toBeNull();
    expect(renames()).toEqual([]);
    expect(input().hasAttribute("data-palette-edit")).toBe(true);
    click(back);
    expect(input().hasAttribute("data-palette-edit")).toBe(false);
    expect(renames()).toEqual([]);
  });

  it("goes back on Escape from the focused Back button, with focus in the search field", () => {
    type("rename");
    click(row("action:chat-rename"));
    type("Something else");
    const back = editButton("Back")!;
    back.focus();
    keyOn(back, "Escape");
    expect(dialog()).not.toBeNull();
    expect(input().hasAttribute("data-palette-edit")).toBe(false);
    expect(document.activeElement).toBe(input());
    expect(renames()).toEqual([]);
  });

  it("still saves on Enter in the title field", () => {
    type("rename");
    click(row("action:chat-rename"));
    type("Palette plan");
    keyOn(input(), "Enter");
    expect(dialog()).toBeNull();
    expect(renames()).toEqual([{ type: "renameTask", botId: "meti", threadId: "meti-main", title: "Palette plan" }]);
  });

  it("renames nothing when the title is the same or empty", () => {
    type("rename");
    press("Enter");
    press("Enter");
    reopen();
    type("rename");
    press("Enter");
    type("   ");
    press("Enter");
    expect(renames()).toEqual([]);
  });
});

describe("Undo of Start fresh", () => {
  const startFresh = () => {
    type("start fresh");
    press("Enter");
    expect(dialog()).toBeNull();
    expect(getPowerToast()!.actions.map((one) => one.label)).toEqual(["Undo"]);
  };

  it("cancels the reset while it is held, so nothing reaches the server", () => {
    startFresh();
    getPowerToast()!.actions[0]!.run();
    expect(hasPendingFresh("meti", "meti-main")).toBe(false);
    expect(getPowerToast()).toBeNull();
    expect(fixture.serverApi.mock.calls.map(([path]) => path)).not.toContain("/api/bots/meti/start-fresh");
  });

  it("goes away when a message sends the reset early", async () => {
    startFresh();
    await act(async () => { await flushPendingFresh("meti", "meti-main"); });
    expect(fixture.serverApi).toHaveBeenCalledWith("/api/bots/meti/start-fresh", expect.objectContaining({ method: "POST" }));
    expect(getPowerToast()).toBeNull();
  });
});

describe("a view-only bot", () => {
  it("shows no New thread, Start fresh or Change model row, and keeps Copy link, screen and memory", () => {
    fixture.access = "view";
    reopen();
    expect(rowIds()).not.toContain("action:new-thread");
    for (const [query, id] of [["new thread", "action:new-thread"], ["start fresh", "action:chat-fresh"], ["change model", "action:chat-model"], ["rename", "action:chat-rename"], ["pin", "action:chat-pin"], ["archive", "action:chat-archive"]] as const) {
      type(query);
      expect(row(id), id).toBeNull();
    }
    type("copy link");
    expect(row("action:chat-link")).not.toBeNull();
    type("screen");
    expect(row("action:chat-screen")).not.toBeNull();
    type("remembers");
    expect(row("action:chat-memory")).not.toBeNull();
  });
});

describe("a thread that the chat controls cannot write to", () => {
  const changes = [["start fresh", "action:chat-fresh"], ["change model", "action:chat-model"], ["rename", "action:chat-rename"], ["pin", "action:chat-pin"], ["archive", "action:chat-archive"]] as const;

  it.each([["a guest's thread that was not opened to them", false], ["a thread whose access is not known yet", null]] as const)("shows no row that changes %s, and keeps screen and memory", (_name, write) => {
    fixture.write = write;
    reopen();
    for (const [query, id] of changes) {
      type(query);
      expect(row(id), id).toBeNull();
    }
    type("screen");
    expect(row("action:chat-screen")).not.toBeNull();
    type("remembers");
    expect(row("action:chat-memory")).not.toBeNull();
  });

  it("shows those rows once the chat controls may write", () => {
    reopen();
    for (const [query, id] of changes) {
      type(query);
      expect(row(id), id).not.toBeNull();
    }
  });
});
