// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { openWhiteboardFor } from "@/lib/whiteboard-open";
import type { Bot } from "@/state/store";
import type { WhiteboardSummary } from "../../../shared/whiteboard";

const fixture = vi.hoisted(() => ({ boards: [] as unknown[] }));
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({ state: original.initialState, dispatch: vi.fn() }) };
});
vi.mock("@/state/whiteboard-boards", async (original) => ({
  ...await original<typeof import("@/state/whiteboard-boards")>(),
  useThreadWhiteboards: () => fixture.boards,
}));

const { LibraryTab } = await import("./LibraryTab");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const bot = { id: "scout", threadId: "t-scout", name: "Scout", title: "", description: "", notifications: true, color: "green", unread: false, messages: [],
  modelSelection: { instanceId: "x", model: "x" } } as unknown as Bot;
const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  fixture.boards = [{ id: "wb-a", title: "Launch plan", updatedAt: 2 }, { id: "wb-b", title: "Pricing sketch", updatedAt: 1 }] as WhiteboardSummary[];
  vi.stubGlobal("fetch", vi.fn(async () => reply({ topics: [], entries: [], text: "", exists: false, overview: {} })));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });

it("opens a whiteboard of the chat in the page pane from its row in the Library tab (AC-29)", async () => {
  await act(async () => root.render(createElement(LibraryTab, { bot, onOpen: () => {} })));
  await settle();
  const rows = [...host.querySelectorAll<HTMLElement>('[data-panel-row="whiteboard"]')];
  expect(rows.map((row) => row.textContent)).toEqual(["Launch plan", "Pricing sketch"]);
  expect(openWhiteboardFor("t-scout")).toBeUndefined();
  await act(async () => rows[1]!.click());
  expect(openWhiteboardFor("t-scout")).toEqual({ boardId: "wb-b" });
});
