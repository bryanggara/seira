// @vitest-environment happy-dom
// The : list puts emoji in by name, and a typed :shortcode: turns into its emoji, in one-to-one chats, rooms and threads.
// The desktop app and the web app share this composer, on a wide screen and in the phone layout.
import { createElement, type ComponentProps } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bot, Group } from "@/state/store";
import { restoreComposerDraft } from "@/lib/drafts";
import { setSendKey, type SendKey } from "@/lib/send-key";

const fixture = vi.hoisted(() => ({ dispatch: vi.fn() }));
const ENGINE = "claude-3f0c2b1e-9d1a-4c55-8a51-0a3a6f1e2b7c";
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({
    state: { ...original.initialState, bots: [scout, juniper], instances: [{
      instanceId: ENGINE, driverKind: "claudeAgent", displayName: "Claude", capabilities: { agentsMcp: true },
    }] },
    dispatch: fixture.dispatch,
  }) };
});
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/use-mention-tools", () => ({ useMentionTools: () => [] }));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => true }));
vi.mock("./CallView", () => ({ CallButton: () => null }));
vi.mock("./GroupCallView", () => ({ GroupCallButton: () => null }));

import { Composer } from "./Composer";

const scout: Bot = {
  id: "scout", threadId: "scout-thread", name: "Scout", title: "", description: "",
  color: "blue", notifications: false, unread: false, busy: false, messages: [],
  modelSelection: { instanceId: ENGINE, model: "fake" },
};
const juniper: Bot = { ...scout, id: "juniper", threadId: "juniper-thread", name: "Juniper", color: "teal" };
const scoutInThread: Bot = { ...scout, threadId: "scout-side", tasks: [{ threadId: "scout-side", title: "Launch notes", createdAt: 1 }] };
const room: Group = {
  id: "room", threadId: "room-thread", name: "Launch", memberIds: [scout.id, juniper.id],
  defaultResponder: { kind: "member", botId: scout.id }, bulletin: "", unread: false, createdAt: 1, setupCompletedAt: 1, messages: [],
};
const roomInThread: Group = { ...room, threadId: "room-side", tasks: [{ threadId: "room-side", title: "Launch day", createdAt: 1 }] };

const places: { where: string; props: ComponentProps<typeof Composer>; draft: string; sends: "send" | "sendGroup" }[] = [
  { where: "a one-to-one chat", props: { bot: scout }, draft: "bot:scout:scout-thread", sends: "send" },
  { where: "a bot's thread", props: { bot: scoutInThread }, draft: "bot:scout:scout-side", sends: "send" },
  { where: "a room", props: { group: room, members: [scout, juniper] }, draft: "group:room:room-thread", sends: "sendGroup" },
  { where: "a room's thread", props: { group: roomInThread, members: [scout, juniper] }, draft: "group:room:room-side", sends: "sendGroup" },
];

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  localStorage.removeItem("seira.emoji.uses");
  for (const { draft } of places) restoreComposerDraft(draft, { text: "", attachments: [] });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
  for (const { draft } of places) restoreComposerDraft(draft, { text: "", attachments: [] });
  localStorage.removeItem("seira.emoji.uses");
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const input = () => container.querySelector("textarea")!;
// A shut list stays a moment for its exit motion, inert and hidden from screen readers, like the / and @ lists.
const list = () => container.querySelector('[role="listbox"][data-ui="composer.emoji"]:not([inert])');
const options = () => [...container.querySelectorAll<HTMLElement>('[data-ui="composer.emoji"] [role="option"]')];
const shown = () => options().map((one) => one.textContent ?? "");
const selected = () => options().findIndex((one) => one.getAttribute("aria-selected") === "true");
function show(draft: string, text: string, caret = text.length) {
  flushSync(() => restoreComposerDraft(draft, { text, attachments: [] }));
  input().setSelectionRange(caret, caret);
  flushSync(() => input().dispatchEvent(new KeyboardEvent("keyup", { key: "a", bubbles: true })));
}
function type(text: string, inputType = "insertText", caret = text.length) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input(), text);
  input().setSelectionRange(caret, caret);
  flushSync(() => input().dispatchEvent(new InputEvent("input", { bubbles: true, inputType })));
}
function press(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  flushSync(() => input().dispatchEvent(event));
  return event;
}
const sent = () => fixture.dispatch.mock.calls.map(([action]) => action).filter((action) => action.type === "sendGroup" || action.type === "send");

describe.each(places)("the : list in $where", ({ props, draft, sends }) => {
  beforeEach(() => flushSync(() => root.render(createElement(Composer, props))));

  it("offers 🔥 for :fi, and Enter puts it in without sending", () => {
    show(draft, ":fi");
    expect(shown()[0]).toContain("🔥");
    expect(shown()[0]).toContain(":fire:");
    press("Enter");
    expect(input().value).toBe("🔥");
    expect(list()).toBeNull();
    expect(sent()).toEqual([]);
    press("Enter");
    expect(sent()).toEqual([expect.objectContaining({ type: sends, text: "🔥" })]);
  });

  it("turns a typed :fire: into 🔥", () => {
    type("so hot :fire");
    expect(shown()[0]).toContain("🔥");
    type("so hot :fire:");
    expect(input().value).toBe("so hot 🔥");
    expect(list()).toBeNull();
  });

  it("leaves a code block in a quote or a list item alone", () => {
    for (const block of ["> ~~~\n> ", "> ```\n> ", "- ~~~\n  ", "> ~~~\n> > ~~~\n> ", "- ~~~\n  > ~~~\n  "]) {
      type(`${block}:fi`);
      expect(list(), block).toBeNull();
      type(`${block}:fire`);
      type(`${block}:fire:`);
      expect(input().value).toBe(`${block}:fire:`);
    }
  });

  it("never opens for 10:30, https://x or `a:b`", () => {
    for (const text of ["10:30", "https://x", "`a:b`", "meet at 10:30", "see https://example.com", "run `x :fi`"]) {
      show(draft, text);
      expect(list(), text).toBeNull();
      type(text);
      expect(list(), text).toBeNull();
    }
  });

  it("leaves a link's address alone with the caret mid-draft, and opens in prose and after an escaped backtick", () => {
    for (const text of ["<https://example.com/(:fi)>", "https://example.com/(:fi)", "[a](https://x.com/(:fi))", "[docs](\n  /files/(:fi)\n)", "ftp://example.com/(:fi)", "[docs](/files/(:fi", "[docs](\n  /files/(:fi"]) {
      show(draft, text, text.indexOf(":fi") + 3);
      expect(list(), text).toBeNull();
      const full = text.replace(":fi", ":fire:");
      type(full.replace(":fire:", ":fire"), "insertText", text.indexOf(":fi") + 5);
      type(full, "insertText", text.indexOf(":fi") + 6);
      expect(input().value, text).toBe(full);
    }
    for (const text of ["a (:fi) b", "\\` literal :fi", "[docs](\n  /files/\n) see (:fi) ok", "[:fi", "[ref](/file`) see :fi"]) {
      show(draft, text, text.indexOf(":fi") + 3);
      expect(shown()[0], text).toContain("🔥");
    }
  });
});

describe("the : list's keys and clicks", () => {
  beforeEach(() => flushSync(() => root.render(createElement(Composer, { bot: scout }))));

  it("moves with the arrows and Tab, and Enter puts in the highlighted one", () => {
    show(places[0].draft, "hi :fi");
    expect(selected()).toBe(0);
    press("ArrowDown");
    expect(selected()).toBe(1);
    press("Tab");
    expect(selected()).toBe(2);
    press("Tab", { shiftKey: true });
    expect(selected()).toBe(1);
    press("ArrowUp");
    press("ArrowUp");
    expect(selected(), "wraps to the last").toBe(options().length - 1);
    press("ArrowDown");
    press("ArrowDown");
    const second = options()[1]!.querySelector("[aria-hidden]")!.textContent;
    press("Enter");
    expect(input().value).toBe(`hi ${second}`);
  });

  it("tells a screen reader which row is highlighted while the focus stays in the box", () => {
    input().focus();
    expect(input().getAttribute("aria-autocomplete")).toBe("list");
    expect(input().hasAttribute("aria-controls")).toBe(false);
    show(places[0].draft, "hi :fi");
    const active = () => document.getElementById(input().getAttribute("aria-activedescendant") ?? "");
    expect(input().getAttribute("aria-controls")).toBe(list()!.id);
    expect(active()).toBe(options()[0]);
    press("ArrowDown");
    expect(active()).toBe(options()[1]);
    press("Tab");
    expect(active()).toBe(options()[2]);
    press("ArrowUp");
    expect(active()).toBe(options()[1]);
    expect(document.activeElement).toBe(input());
    press("Escape");
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
    expect(input().hasAttribute("aria-controls")).toBe(false);
    type("hi :fir");
    expect(active(), "open again").toBe(options()[0]);
    press("Enter");
    expect(input().hasAttribute("aria-activedescendant"), "after a pick").toBe(false);
  });

  it("hangs from the caret's line when the shortcode wraps past the colon's line", () => {
    // happy-dom lays nothing out: ten characters to a 24px line, in an 80×200 box at the window's top left.
    Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get: () => document.body });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.textContent !== "​") return new DOMRect(0, 0, 80, 200);
      const before = this.previousSibling?.textContent?.length ?? 0;
      return new DOMRect((before % 10) * 8, Math.floor(before / 10) * 24, 0, 24);
    });
    try {
      show(places[0].draft, "(((((((((:fi");
      expect((list() as HTMLElement).style.bottom, "the colon is on the first line, the caret on the second").toBe(`${200 - 24 + 8}px`);
      show(places[0].draft, "((:fi");
      expect((list() as HTMLElement).style.bottom, "all on the first line").toBe(`${200 + 8}px`);
    } finally {
      delete (HTMLElement.prototype as { offsetParent?: unknown }).offsetParent;
    }
  });

  it("Esc shuts it and keeps the typed words", () => {
    show(places[0].draft, "hi :fi");
    press("Escape");
    expect(list()).toBeNull();
    expect(input().value).toBe("hi :fi");
    type("hi :fir");
    expect(list(), "opens again on the next letter").not.toBeNull();
  });

  it("keeps the words after the shortcode, by Enter or a click", () => {
    show(places[0].draft, "Try :fi reworks", 7);
    press("Enter");
    expect(input().value).toBe("Try 🔥 reworks");
    show(places[0].draft, "Try :fi reworks", 7);
    flushSync(() => options()[0]!.click());
    expect(input().value).toBe("Try 🔥 reworks");
  });

  it("stays shut with the caret inside a word, so Enter keeps the word whole", () => {
    show(places[0].draft, "Try :fireworks", 7);
    expect(list()).toBeNull();
    press("Enter");
    expect(sent()).toEqual([expect.objectContaining({ type: "send", text: "Try :fireworks" })]);
  });

  it("turns :fire: into 🔥 when the closing colon is typed over a selection", () => {
    type(":fireX");
    type(":fire:");
    expect(input().value).toBe("🔥");
  });

  it("leaves a pasted closing colon as text", () => {
    type(":fire");
    type(":fire:", "insertFromPaste");
    expect(input().value).toBe(":fire:");
  });

  it("leaves an undone or redone closing colon as text", () => {
    for (const inputType of ["historyUndo", "historyRedo"]) {
      type(":fire");
      type(":fire:", inputType);
      expect(input().value, inputType).toBe(":fire:");
    }
  });

  it("opens and converts in prose after a code block", () => {
    for (const block of ["> ```\n", "- ```\n  x\n", "10. a\n    "]) {
      type(`${block}:fi`);
      expect(list(), block).not.toBeNull();
      expect(shown()[0], block).toContain("🔥");
      type(`${block}:fire`);
      type(`${block}:fire:`);
      expect(input().value).toBe(`${block}🔥`);
    }
  });

  it("a click puts the emoji in", () => {
    show(places[0].draft, "ship it :roc");
    flushSync(() => options()[0]!.click());
    expect(input().value).toBe("ship it 🚀");
  });

  it("puts the emoji used most first, remembered on this device", () => {
    show(places[0].draft, ":firew");
    press("Enter");
    expect(input().value).toBe("🎆");
    show(places[0].draft, ":fi");
    expect(shown()[0]).toContain("🎆");
    expect(JSON.parse(localStorage.getItem("seira.emoji.uses") ?? "{}")).toEqual({ "🎆": 1 });
  });

  it("stays shut while the @ list is open", () => {
    show(places[0].draft, "@Jun");
    expect(container.querySelector('[data-ui="composer.mention"]')).not.toBeNull();
    expect(list()).toBeNull();
  });
});

describe("the : list leaves Enter with Shift, Ctrl or ⌘ to the composer", () => {
  beforeEach(() => flushSync(() => root.render(createElement(Composer, { bot: scout }))));
  afterEach(() => setSendKey("enter"));

  it("Shift+Enter starts a new line and keeps :fi when Enter sends", () => {
    show(places[0].draft, "Keep :fi");
    expect(list()).not.toBeNull();
    expect(press("Enter", { shiftKey: true }).defaultPrevented, "the box puts the new line in").toBe(false);
    expect(input().value).toBe("Keep :fi");
    expect(sent()).toEqual([]);
  });

  it.each<[SendKey, KeyboardEventInit]>([
    ["enter", { ctrlKey: true }],
    ["enter", { metaKey: true }],
    ["shift-enter", { shiftKey: true }],
    ["mod-enter", { ctrlKey: true }],
    ["mod-enter", { metaKey: true }],
  ])("in %s mode, Enter with %o sends Keep :fi as typed", (mode, keys) => {
    flushSync(() => setSendKey(mode));
    show(places[0].draft, "Keep :fi");
    expect(list()).not.toBeNull();
    press("Enter", keys);
    expect(sent()).toEqual([expect.objectContaining({ type: "send", text: "Keep :fi" })]);
  });

  it.each<SendKey>(["enter", "shift-enter", "mod-enter"])("in %s mode, Enter alone still puts 🔥 in", (mode) => {
    flushSync(() => setSendKey(mode));
    show(places[0].draft, "Keep :fi");
    expect(press("Enter").defaultPrevented).toBe(true);
    expect(input().value).toBe("Keep 🔥");
    expect(sent()).toEqual([]);
  });
});

describe("the : list in the phone layout", () => {
  it("puts 🔥 in for :fi", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("max-width: 767.98px"), addEventListener() {}, removeEventListener() {} }));
    flushSync(() => root.render(createElement(Composer, { bot: scout })));
    show(places[0].draft, ":fi");
    expect(shown()[0]).toContain("🔥");
    flushSync(() => options()[0]!.click());
    expect(input().value).toBe("🔥");
  });
});
