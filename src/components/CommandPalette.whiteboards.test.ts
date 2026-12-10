// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { openWhiteboardFor } from "@/lib/whiteboard-open";
import type { Bot } from "@/state/store";
import type { WhiteboardSummary } from "../../shared/whiteboard";

const fixture = vi.hoisted(() => ({ dispatch: vi.fn(), state: {} as Record<string, unknown>, boards: [] as unknown[] }));
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return {
    ...original,
    api: vi.fn(() => new Promise(() => {})),
    useStore: () => ({ state: { ...original.initialState, ...fixture.state }, dispatch: fixture.dispatch }),
  };
});
vi.mock("@/lib/thread-preferences", () => ({ useShowThreads: () => true }));
vi.mock("@/lib/palette-facts", async () => {
  const { fullFacts } = await import("@/testing/palette-fixtures");
  return { usePaletteFacts: () => fullFacts() };
});
vi.mock("@/state/whiteboard-boards", async (original) => ({
  ...await original<typeof import("@/state/whiteboard-boards")>(),
  useThreadWhiteboards: () => fixture.boards,
}));

import { CommandPalette, openCommandPalette } from "./CommandPalette";

const analyst = {
  id: "analyst", threadId: "t-main", name: "Analyst", title: "", description: "", color: "blue", notifications: false, unread: false, busy: false,
  messages: [], section: "", modelSelection: { instanceId: "claude", model: "fake" }, tasks: [],
} as unknown as Bot;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
const type = (text: string) => act(() => {
  const input = document.querySelector("input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const press = (key: string) => act(() => { document.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });

beforeEach(() => {
  fixture.state = { bots: [analyst], groups: [], activeView: "chat", selectedId: "analyst" };
  fixture.boards = [{ id: "wb-roadmap", title: "Roadmap sketch", updatedAt: 1 }] as WhiteboardSummary[];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => { root.render(createElement(CommandPalette)); });
  act(() => openCommandPalette());
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

it("opens a whiteboard of the chat on screen in its page pane when the person picks its row (AC-29)", () => {
  type("roadmap");
  const row = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((one) => one.textContent?.includes("Roadmap sketch"));
  expect(row).toBeDefined();
  expect(row!.getAttribute("role")).toBe("option");
  expect(row!.getAttribute("aria-label")).toBe("Open whiteboard, Roadmap sketch, Whiteboards");
  expect(openWhiteboardFor("t-main")).toBeUndefined();
  press("Enter");
  expect(openWhiteboardFor("t-main")).toEqual({ boardId: "wb-roadmap" });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
