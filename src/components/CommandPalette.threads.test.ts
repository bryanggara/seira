// @vitest-environment happy-dom
import { createElement } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bot, Group, Task } from "@/state/store";

const fixture = vi.hoisted(() => ({
  dispatch: vi.fn(),
  search: null as null | ((value: { hits: unknown[] }) => void),
  state: {} as Record<string, unknown>,
}));
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return {
    ...original,
    api: vi.fn(() => new Promise((resolve) => { fixture.search = resolve; })),
    useStore: () => ({ state: { ...original.initialState, ...fixture.state }, dispatch: fixture.dispatch }),
  };
});
vi.mock("@/lib/thread-preferences", () => ({ useShowThreads: () => true }));

vi.mock("@/lib/palette-facts", async () => {
  const { fullFacts } = await import("@/testing/palette-fixtures");
  return { usePaletteFacts: () => fullFacts() };
});

import { CommandPalette, openCommandPalette } from "./CommandPalette";

const NOW = Date.UTC(2026, 11, 4, 9, 0);
const task = (threadId: string, title: string, updatedAt: number, extra: Partial<Task> = {}): Task => ({ threadId, title, createdAt: updatedAt, updatedAt, ...extra });
const analyst: Bot = {
  id: "analyst", threadId: "t-main", name: "Analyst", title: "Numbers", description: "",
  color: "blue", notifications: false, unread: false, busy: false, messages: [], section: "",
  modelSelection: { instanceId: "claude", model: "fake" },
  tasks: [
    task("t-main", "Main", NOW - 60_000),
    task("t-churn", "Churn deep-dive", NOW - 3_600_000, { unread: true }),
    task("t-tweet-1", "Tweet thread", NOW - 2 * 86_400_000),
    task("t-old", "Churn archive 2025", NOW - 9 * 86_400_000, { archivedAt: NOW - 8 * 86_400_000 }),
    task("t-run", "Churn nightly run", NOW - 120_000, { routineRunId: "run-1" }),
  ],
};
const writer: Bot = { ...analyst, id: "writer", threadId: "w-main", name: "Writer", tasks: [task("w-main", "Main", NOW - 30 * 86_400_000), task("t-tweet-2", "Tweet thread", NOW - 2 * 86_400_000 - 5_000, { activity: "waiting-on-you" })] };
const room = { id: "launch", threadId: "r-main", name: "Launch room", memberIds: [analyst.id], tasks: [{ threadId: "r-check", title: "Launch checklist", createdAt: NOW - 600_000, updatedAt: NOW - 600_000 }] } as unknown as Group;

let root: Root;
let host: HTMLDivElement;
const render = () => act(() => { root.render(createElement(CommandPalette)); });
const open = () => act(() => openCommandPalette());
const type = (text: string) => act(() => {
  const input = document.querySelector("input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const press = (key: string) => act(() => { document.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
const list = () => document.querySelector('[role="dialog"] .overflow-y-auto')!;
const rowTexts = () => [...list().querySelectorAll("button")].map((row) => row.textContent ?? "");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(NOW);
  fixture.state = { bots: [analyst, writer], groups: [room], activeView: "chat", selectedId: "analyst" };
  fixture.search = null;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  render();
  open();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("threads in the command palette", () => {
  it("finds a thread by its title at once, before any message search answers, with its owner and unread mark", () => {
    type("churn");
    expect(list().textContent).toContain("Threads");
    const rows = rowTexts();
    expect(rows[0]).toContain("Churn deep-dive");
    expect(rows[0]).toContain("Analyst");
    expect(list().querySelector('[aria-label="Unread"]')).not.toBeNull();
    expect(rows.some((row) => row.includes("Churn nightly run"))).toBe(false);
  });

  it("lists an archived thread that matches, marked as archived, after the open ones", () => {
    type("churn");
    const rows = rowTexts();
    const archived = rows.findIndex((row) => row.includes("Churn archive 2025"));
    expect(archived).toBeGreaterThan(rows.findIndex((row) => row.includes("Churn deep-dive")));
    expect(rows[archived]).toContain("Archived");
  });

  it("opens a bot's thread and a room's thread on Enter", () => {
    type("churn deep");
    press("Enter");
    expect(fixture.dispatch).toHaveBeenCalledWith({ type: "switchTask", botId: "analyst", threadId: "t-churn" });
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    open();
    type("checklist");
    press("Enter");
    expect(fixture.dispatch).toHaveBeenCalledWith({ type: "select", id: "launch" });
    expect(fixture.dispatch).toHaveBeenCalledWith({ type: "switchGroupTask", groupId: "launch", threadId: "r-check" });
  });

  it("says it is searching messages, not that nothing matches, until the search answers", async () => {
    type("zebra");
    expect(list().textContent).toContain("Searching messages…");
    expect(list().textContent).not.toContain("Nothing matches");
    await act(async () => { vi.advanceTimersByTime(150); });
    expect(list().textContent).toContain("Searching messages…");
    await act(async () => { fixture.search!({ hits: [] }); });
    expect(list().textContent).not.toContain("Searching messages…");
    expect(list().textContent).toContain("Nothing matches “zebra”");
  });

  it("lists recent threads after This chat and Suggested when nothing is typed, without the one on screen", () => {
    expect(list().textContent).toContain("Recent threads");
    const threadRows = [...list().querySelectorAll<HTMLElement>('[data-palette-row^="thread:"]')];
    expect(threadRows.length).toBeLessThanOrEqual(4);
    expect(threadRows[0]!.textContent).toContain("Launch checklist");
    expect(threadRows.some((row) => row.textContent!.includes("Main") && row.textContent!.includes("Analyst"))).toBe(false);
    expect(threadRows.some((row) => row.textContent!.includes("Churn archive 2025"))).toBe(false);
    act(() => threadRows[0]!.click());
    expect(fixture.dispatch).toHaveBeenCalledWith({ type: "switchGroupTask", groupId: "launch", threadId: "r-check" });
  });

  it("shows the date and time on threads that share a title, and the waiting mark", () => {
    type("tweet");
    const rows = rowTexts().filter((row) => row.includes("Tweet thread"));
    expect(rows).toHaveLength(2);
    expect(rows[0]).not.toContain("2 days ago");
    expect(rows[0]).not.toBe(rows[1]);
    expect(rows.find((row) => row.includes("Writer"))).toContain("Waiting");
  });
});
