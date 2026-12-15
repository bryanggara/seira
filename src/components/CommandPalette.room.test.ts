// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fullContext } from "@/components/settings/settings-index";
import { fullFacts, makeBot, makeRoom } from "@/testing/palette-fixtures";

const fixture = vi.hoisted(() => ({
  dispatch: vi.fn(),
  selectedId: "launch",
  pepperAccess: "edit",
  working: false,
}));

vi.mock("@/state/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/api")>()),
  api: vi.fn(async (path: string) => (path.startsWith("/api/whiteboards") ? { whiteboards: [] } : {})),
}));

vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return {
    ...original,
    api: vi.fn(async () => ({ hits: [] })),
    useStore: () => ({
      state: {
        ...original.initialState,
        activeView: "chat",
        selectedId: fixture.selectedId,
        bots: [{ ...makeBot("pepper", "Pepper"), yourAccess: fixture.pepperAccess }, { ...makeBot("basil", "Basil"), yourAccess: "edit" }],
        groups: [
          {
            ...makeRoom("launch", "Launch"), threadId: "launch-main", memberIds: ["pepper", "basil"], messages: [],
            tasks: [
              { threadId: "launch-main", title: "Pricing page copy", createdAt: 2, ...(fixture.working ? { working: true, busyBotId: "basil" } : { working: false }) },
              { threadId: "launch-old", title: "New thread", createdAt: 1 },
            ],
          },
          { ...makeRoom("dm-basil", "Basil"), threadId: "dm-basil-main", memberIds: ["basil"], dm: true, messages: [], tasks: [{ threadId: "dm-basil-main", title: "Basil", createdAt: 1 }] },
        ],
      },
      dispatch: fixture.dispatch,
    }),
  };
});
vi.mock("@/lib/cloud-guest", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/cloud-guest")>()), useCanWriteIn: () => true }));
vi.mock("@/lib/interface-mode",async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/interface-mode")>()), useAdvancedMode: () => true }));
vi.mock("@/lib/palette-facts", () => ({ usePaletteFacts: () => fullFacts({ settings: fullContext({ advanced: true, desktop: true }) }) }));

import { clearToast, getPowerToast } from "@/lib/power";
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
const reopen = () => {
  flushSync(() => root.unmount());
  host.remove();
  render();
};
beforeEach(() => {
  localStorage.clear();
  Object.assign(fixture, { selectedId: "launch", pepperAccess: "edit", working: false });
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
const click = (element: Element | null) => flushSync(() => (element as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true })));
const rowIds = () => [...document.querySelectorAll("[data-palette-row]")].map((row) => row.getAttribute("data-palette-row"));
const row = (id: string) => document.querySelector(`[data-palette-row="${id}"]`);
const heads = () => [...document.querySelectorAll("[data-palette-section]")].map((head) => head.textContent);
const THREAD_ROWS = ["action:chat-rename", "action:chat-pin", "action:chat-archive", "action:chat-link"];

describe("Ctrl K in a room this person can write in", () => {
  it("opens with This chat for the room thread, and New thread in the room among the suggestions", () => {
    expect(heads().slice(0, 2)).toEqual(["This chat · Launch", "Suggested"]);
    expect(rowIds().slice(0, 4)).toEqual(THREAD_ROWS);
    expect(rowIds()).toContain("action:new-thread");
    expect(document.querySelector("[data-palette-scope]")!.textContent).toBe("Launch · Pricing page copy");
  });

  it("starts a room thread from New thread in Launch", () => {
    expect(row("action:new-thread")!.textContent).toContain("New thread in Launch");
    click(row("action:new-thread"));
    expect(dialog()).toBeNull();
    expect(fixture.dispatch.mock.calls).toEqual([[{ type: "newGroupTask", groupId: "launch" }]]);
  });

  it("starts a room thread when new thread is typed and Enter pressed, though an old thread has that title", () => {
    type("new thread");
    expect(rowIds()[0]).toBe("action:new-thread");
    expect(rowIds()).toContain("thread:launch-old");
    press("Enter");
    expect(dialog()).toBeNull();
    expect(fixture.dispatch.mock.calls).toEqual([[{ type: "newGroupTask", groupId: "launch" }]]);
  });

  it("archives an idle room thread with the room's action, and Undo puts it back", () => {
    type("archive");
    click(row("action:chat-archive"));
    expect(dialog()).toBeNull();
    expect(fixture.dispatch).toHaveBeenCalledWith({ type: "archiveGroupTask", groupId: "launch", threadId: "launch-main", archivedAt: expect.any(Number) });
    const toast = getPowerToast()!;
    expect(toast.text).toBe("Archived “Pricing page copy”");
    toast.actions[0]!.run();
    expect(fixture.dispatch).toHaveBeenLastCalledWith({ type: "archiveGroupTask", groupId: "launch", threadId: "launch-main", archivedAt: null });
  });

  it("pins with the room's action and the thread's stored title", () => {
    type("pin");
    click(row("action:chat-pin"));
    expect(fixture.dispatch).toHaveBeenCalledWith({ type: "pinGroupTask", groupId: "launch", threadId: "launch-main", pinned: true, title: "Pricing page copy" });
  });
});

describe("Ctrl K in a room thread a bot is working in", () => {
  it("offers no Archive, as the room's menu does not, and keeps the other thread rows", () => {
    fixture.working = true;
    reopen();
    expect(rowIds().slice(0, 3)).toEqual(["action:chat-rename", "action:chat-pin", "action:chat-link"]);
    type("archive");
    expect(row("action:chat-archive")).toBeNull();
    expect(fixture.dispatch).not.toHaveBeenCalled();
  });
});

describe("Ctrl K where this person cannot start a room thread", () => {
  const changes = [["new thread", "action:new-thread"], ["rename", "action:chat-rename"], ["pin", "action:chat-pin"], ["archive", "action:chat-archive"]] as const;

  it("shows no row that changes a room with a bot this person can only view, and keeps Copy link", () => {
    fixture.pepperAccess = "view";
    reopen();
    expect(rowIds()).not.toContain("action:new-thread");
    for (const [query, id] of changes) {
      type(query);
      expect(row(id), id).toBeNull();
    }
    type("copy link");
    expect(row("action:chat-link")).not.toBeNull();
  });

  it("shows no New thread and no This chat in a direct message, which keeps one thread", () => {
    fixture.selectedId = "dm-basil";
    reopen();
    expect(heads()[0]).not.toMatch(/^This chat/);
    expect(rowIds()).not.toContain("action:new-thread");
    for (const [query, id] of changes) {
      type(query);
      expect(row(id), id).toBeNull();
    }
  });
});

describe("Ctrl K prefixes in a room", () => {
  const prefixKeys = () => [...document.querySelectorAll("[data-palette-prefixes] kbd")].map((key) => key.textContent);

  it("> lists This chat for the room thread and New thread in Launch, with no / since no bot is open", () => {
    expect(prefixKeys()).toEqual([">", "@", "#", "?"]);
    type(">");
    expect(heads()).toEqual(["This chat · Launch", "Actions"]);
    expect(rowIds().slice(0, 4)).toEqual(THREAD_ROWS);
    expect(row("action:new-thread")!.textContent).toContain("New thread in Launch");
  });

  it("starts a room thread when >new thread is typed and Enter pressed", () => {
    type(">new thread");
    expect(rowIds()[0]).toBe("action:new-thread");
    press("Enter");
    expect(dialog()).toBeNull();
    expect(fixture.dispatch.mock.calls).toEqual([[{ type: "newGroupTask", groupId: "launch" }]]);
  });

  it("# lists the old New thread thread and no action", () => {
    type("#new thread");
    expect(rowIds()).toContain("thread:launch-old");
    expect(row("action:new-thread")).toBeNull();
  });

  it("> shows only Copy link in a room with a bot this person can only view", () => {
    fixture.pepperAccess = "view";
    reopen();
    type(">");
    expect(row("action:chat-link")).not.toBeNull();
    for (const id of ["action:new-thread", "action:chat-rename", "action:chat-pin", "action:chat-archive"]) expect(row(id), id).toBeNull();
  });

  it("> shows no New thread and no This chat in a direct message", () => {
    fixture.selectedId = "dm-basil";
    reopen();
    type(">");
    expect(heads().filter((head) => head?.startsWith("This chat"))).toEqual([]);
    expect(row("action:new-thread")).toBeNull();
  });
});
