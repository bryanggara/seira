// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { t } from "@/lib/i18n";
import { deferStartFresh, flushAllPendingFresh } from "@/lib/pending-fresh";
import { StoreProvider, useStore, type Bot } from "./store";

class FixtureEventSource {
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  close() {}
}

let store!: ReturnType<typeof useStore>;
function StoreReader() { store = useStore(); return null; }
let root: Root;
let calls: { url: string; method: string }[];
let startFresh: () => Promise<Response>;

const refused = () => Promise.resolve(new Response(JSON.stringify({ error: "this thread is already working" }), { status: 409 }));
const held = () => {
  let answer!: () => void;
  startFresh = () => new Promise((resolve) => { answer = () => resolve(new Response("{}")); });
  return () => answer();
};
const sent = (ending: string) => calls.filter((call) => call.method === "POST" && call.url.endsWith(ending)).length;
const defer = (botId: string, threadId: string, onError = vi.fn()) => deferStartFresh({ botId, threadId, delayMs: 8000, onError });
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  calls = [];
  startFresh = () => Promise.resolve(new Response("{}"));
  vi.stubGlobal("EventSource", FixtureEventSource);
  vi.stubGlobal("fetch", async (path: unknown, init?: RequestInit) => {
    const url = String(path);
    calls.push({ url, method: init?.method ?? "GET" });
    if (url.endsWith("/start-fresh")) return startFresh();
    if (url.endsWith("/messages") || url.includes("/cards/")) return new Response("{}");
    return new Response(JSON.stringify({ bots: [], groups: [], instances: [] }));
  });
  root = createRoot(document.createElement("div"));
  flushSync(() => root.render(createElement(StoreProvider, null, createElement(StoreReader))));
});
afterEach(async () => {
  await flushAllPendingFresh();
  flushSync(() => root.unmount());
  vi.unstubAllGlobals();
});

it("sends a message only after the server has started its thread fresh", async () => {
  const answer = held();
  defer("meti", "delayed");
  store.dispatch({ type: "send", botId: "meti", threadId: "delayed", text: "Hello" });
  await vi.waitFor(() => expect(sent("/start-fresh")).toBe(1));
  await tick();
  expect(sent("/messages")).toBe(0);
  answer();
  await vi.waitFor(() => expect(sent("/messages")).toBe(1));
});

it("keeps a message that waited on a refused start fresh, and sends it in the old context only when sent again", async () => {
  startFresh = refused;
  const notice = vi.fn();
  defer("meti", "refused", notice);
  const handBack = vi.fn();
  store.dispatch({ type: "send", botId: "meti", threadId: "refused", text: "Hello", onError: handBack });
  await vi.waitFor(() => expect(handBack).toHaveBeenCalledOnce());
  expect(store.state.error).toBe(t("palette.chat.freshNotSent"));
  expect(notice).not.toHaveBeenCalled();
  expect(sent("/messages")).toBe(0);
  store.dispatch({ type: "send", botId: "meti", threadId: "refused", text: "Hello" });
  await vi.waitFor(() => expect(sent("/messages")).toBe(1));
  expect(sent("/start-fresh")).toBe(1);
});

it("does not hold a message to another thread", async () => {
  const answer = held();
  defer("meti", "waiting");
  store.dispatch({ type: "send", botId: "meti", threadId: "waiting", text: "Hello" });
  store.dispatch({ type: "send", botId: "meti", threadId: "elsewhere", text: "Hi" });
  await vi.waitFor(() => expect(sent("/messages")).toBe(1));
  answer();
  await vi.waitFor(() => expect(sent("/messages")).toBe(2));
});

const chooser = {
  id: "chief", threadId: "cards", name: "Chief", title: "", description: "", unread: false, notifications: true,
  messages: [{ id: "pick", role: "bot", kind: "options", text: "Which one?", at: "2026-11-19T00:00:00.000Z", card: { title: "Which one?", subtitle: "", options: ["Left", "Right"] } }],
} as unknown as Bot;
const pick = () => store.state.bots.find((bot) => bot.id === "chief")?.messages.find((message) => message.id === "pick")?.card;

it("opens a card again and saves nothing when its answer waited on a refused start fresh", async () => {
  flushSync(() => store.dispatch({ type: "botAdded", bot: chooser }));
  startFresh = refused;
  defer("chief", "cards");
  store.dispatch({ type: "answerCard", botId: "chief", messageId: "pick", answer: "Left", threadId: "cards" });
  await vi.waitFor(() => expect(store.state.error).toBe(t("palette.chat.freshNotSent")));
  expect(pick()?.answered).toBeUndefined();
  expect(pick()?.dismissed).toBe(false);
  expect(calls.some((call) => call.url.includes("/cards/"))).toBe(false);
  expect(sent("/messages")).toBe(0);
});
