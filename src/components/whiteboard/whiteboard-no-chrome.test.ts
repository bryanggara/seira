import { readdirSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { initialState, StoreContext, type AppState, type Bot } from "@/state/store";
import { ChatHeadPill } from "../ChatHeadPill";

const components = new URL("../", import.meta.url);
const sources = (pattern: RegExp) => readdirSync(components).filter((name) => pattern.test(name) && !name.includes(".test."));
const read = (name: string) => readFileSync(new URL(name, components), "utf8");

it("adds no whiteboard item to the sidebar and no whiteboard button to the chat header (AC-29)", () => {
  const chrome = [...sources(/^Sidebar.*\.tsx?$/), ...sources(/^(ChatHeadPill|ChatMoreMenu|RoomHeader|AdvancedRoomHeader)\.tsx$/)];
  expect(chrome.length).toBeGreaterThan(20);
  for (const name of chrome) {
    const source = read(name);
    expect(source, name).not.toMatch(/whiteboard/i);
    expect(source, name).not.toMatch(/\bPresentation\b/);
  }
});

it("draws the chat header with no whiteboard control, in a chat that has boards", () => {
  const bot = { id: "rooms", threadId: "main", mainThreadId: "main", name: "Rooms", title: "", description: "", notifications: true, color: "green", unread: false,
    modelSelection: { instanceId: "claude", model: "test" }, messages: [], tasks: [{ threadId: "main", title: "Launch plan", createdAt: 1 }] } as unknown as Bot;
  const html = renderToStaticMarkup(createElement(StoreContext.Provider,
    { value: { state: { ...initialState } as AppState, dispatch: vi.fn(), flushBotPatches: vi.fn(), refreshInstances: vi.fn(), refreshModels: vi.fn() } as never },
    createElement(ChatHeadPill, { bot, avatar: { state: "idle", motion: "none", motionKey: 0, animated: false } as never, privacy: null, onToggle: vi.fn() })));
  expect(html).not.toMatch(/whiteboard/i);
  expect(html).not.toContain("lucide-presentation");
});
