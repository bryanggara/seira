// @vitest-environment happy-dom
import { act, createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fullContext } from "@/components/settings/settings-index";
import { fullFacts, makeBot, makeRoom } from "@/testing/palette-fixtures";

const fixture = vi.hoisted(() => ({
  dispatch: vi.fn(),
  view: "chat",
  skills: [{ name: "weekly-report", description: "Write the weekly report", enabled: true }, { name: "off-skill", description: "", enabled: false }],
  api: vi.fn(),
}));

vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  fixture.api.mockImplementation(async (path: string) => (path.includes("/skills") ? { skills: fixture.skills } : path.startsWith("/api/whiteboards") ? { whiteboards: [] } : { hits: [] }));
  return {
    ...original,
    api: fixture.api,
    useStore: () => ({
      state: {
        ...original.initialState,
        activeView: fixture.view,
        selectedId: "meti",
        bots: [{ ...makeBot("meti", "Meti", [{ threadId: "meti-main", title: "Quarterly plan" }]), yourAccess: "edit" }, makeBot("atlas", "Atlas")],
        groups: [makeRoom("launch", "Launch")],
      },
      dispatch: fixture.dispatch,
    }),
  };
});
vi.mock("@/lib/cloud-guest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/cloud-guest")>()),
  useCanWriteIn: (_threadId: string, level?: string) => level !== "view",
}));
vi.mock("@/state/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/state/api")>()), api: vi.fn(async () => ({ whiteboards: [] })) }));
vi.mock("@/lib/interface-mode", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/interface-mode")>()), useAdvancedMode: () => true }));
vi.mock("@/lib/palette-facts", () => ({ usePaletteFacts: () => fullFacts({ settings: fullContext({ advanced: true, desktop: true }) }) }));

import { getDraft } from "@/lib/drafts";
import { shouldOpenKeyboardShortcuts } from "@/lib/keyboard-shortcuts";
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
  fixture.view = "chat";
  render();
});
afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

const input = () => document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
function type(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  flushSync(() => {
    setter.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const press = (key: string) => flushSync(() => input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
const rowIds = () => [...document.querySelectorAll("[data-palette-row]")].map((row) => row.getAttribute("data-palette-row")!);
const heads = () => [...document.querySelectorAll("[data-palette-section]")].map((head) => head.getAttribute("data-palette-section"));
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

describe("prefixes in the palette", () => {
  it("narrow the list: > actions, @ bots, # group chats and threads, ? places", () => {
    type(">");
    expect(heads()).toEqual(["chat", "actions"]);
    type("@");
    expect(heads()).toEqual(["people"]);
    expect(rowIds()).toEqual(["bot:meti", "bot:atlas"]);
    type("#");
    expect(heads()).toEqual(["threads"]);
    expect(rowIds()).toContain("room:launch");
    type("?phone");
    expect(heads()).toEqual(["goto"]);
    expect(rowIds()[0]).toBe("setting:pair");
  });

  it("do not search the messages on the server", async () => {
    type("@meti");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
    expect(fixture.api.mock.calls.some(([path]) => String(path).startsWith("/api/search"))).toBe(false);
  });

  it("lists the open bot's enabled skills with /, and picking one opens a new thread with the skill in the message box, unsent", async () => {
    type("/");
    await settle();
    expect(rowIds()).toEqual(["skill:weekly-report"]);
    press("Enter");
    expect(fixture.dispatch).toHaveBeenCalledTimes(1);
    const action = fixture.dispatch.mock.calls[0]![0] as { type: string; botId: string; onCreated: (threadId?: string) => void };
    expect(action).toMatchObject({ type: "newTask", botId: "meti" });
    action.onCreated("meti-new");
    expect(getDraft(localStorage, "bot:meti:meti-new")).toBe("/weekly-report ");
    expect(fixture.dispatch.mock.calls.some(([one]) => (one as { type: string }).type === "send")).toBe(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("show as footer hints, and as chips that set the prefix on a phone", () => {
    const hints = document.querySelector("[data-palette-prefixes]")!;
    expect([...hints.querySelectorAll("kbd")].map((key) => key.textContent)).toEqual([">", "@", "#", "/", "?"]);
    const chips = [...document.querySelectorAll<HTMLButtonElement>("[data-palette-chips] button")];
    expect(chips.map((chip) => chip.textContent)).toEqual([">actions", "@bots and people", "#group chats and threads", "/skills", "?where is…"]);
    type("quarter");
    flushSync(() => chips[2]!.click());
    expect(input().value).toBe("#quarter");
    expect(rowIds()).toEqual(["thread:meti-main"]);
    flushSync(() => document.querySelectorAll<HTMLButtonElement>("[data-palette-chips] button")[2]!.click());
    expect(input().value).toBe("quarter");
  });

  it("leave / out when no bot is open", () => {
    flushSync(() => root.unmount());
    host.remove();
    fixture.view = "board";
    render();
    expect([...document.querySelectorAll("[data-palette-prefixes] kbd")].map((key) => key.textContent)).toEqual([">", "@", "#", "?"]);
  });

  it("typing ? in the palette does not open the shortcuts sheet", () => {
    const event = new KeyboardEvent("keydown", { key: "?", bubbles: true, cancelable: true });
    Object.defineProperty(event, "target", { value: input() });
    expect(shouldOpenKeyboardShortcuts(event)).toBe(false);
  });
});
