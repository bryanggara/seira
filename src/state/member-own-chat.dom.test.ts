// @vitest-environment happy-dom
import { createElement, type Dispatch } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initialState, openBot, StoreProvider, useStore, type Action, type AppState, type Bot } from "./store";

const sentToMember = (extra: Partial<Bot> = {}): Bot => {
  const bot = {
    id: "B", name: "B", title: "", description: "", color: "green", unread: false, notifications: true,
    messages: [], modelSelection: { instanceId: "fake", model: "test" }, tasks: [], yourAccess: "chat", ...extra,
  } as Partial<Bot>;
  return bot as Bot;
};
class OfflineEvents {
  onopen = null;
  onerror = null;
  onmessage = null;
  close() {}
}

const original = { bots: initialState.bots, selectedId: initialState.selectedId, hydrated: initialState.hydrated, config: initialState.config };
let root: Root | undefined;
let host: HTMLDivElement;
let state: AppState;
let dispatch: Dispatch<Action>;
let requests: ReturnType<typeof vi.fn<typeof fetch>>;
function Probe() {
  ({ state, dispatch } = useStore());
  return null;
}
const mount = (bots: Bot[], launched = false) => {
  Object.assign(initialState, { bots, selectedId: "B", ...(launched ? { hydrated: true, config: {} } : {}) });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  flushSync(() => root!.render(createElement(StoreProvider, null, createElement(Probe))));
};
const created = (threadId: string) => new Response(JSON.stringify({
  bot: sentToMember({ threadId, tasks: [{ threadId, title: "New conversation", createdAt: 5 }] }),
  task: { threadId, title: "New conversation", createdAt: 5 },
}), { status: 201, headers: { "content-type": "application/json" } });
const madeConversation = () => requests.mock.calls.filter(([path, init]) => path === "/api/bots/B/tasks" && init?.method === "POST");

beforeEach(() => {
  requests = vi.fn<typeof fetch>(async (path) => (path === "/api/bots/B/tasks" ? created("B-mine") : new Promise<Response>(() => {})));
  vi.stubGlobal("fetch", requests);
  vi.stubGlobal("EventSource", OfflineEvents);
});
afterEach(() => {
  if (root) flushSync(() => root!.unmount());
  root = undefined;
  host?.remove();
  Object.assign(initialState, original);
  vi.unstubAllGlobals();
});

it("lands a member who opens a bot with no conversation of theirs in a new one of their own", async () => {
  mount([sentToMember()]);
  flushSync(() => openBot(dispatch, state.bots[0]!, false));
  await vi.waitFor(() => expect(state.bots[0]!.threadId).toBe("B-mine"));
  expect(madeConversation()).toHaveLength(1);
  expect(state.selectedId).toBe("B");
  expect(state.activeView).toBe("chat");
  expect(state.bots[0]!.awaitingThreadSnapshot).toBeFalsy();
});

it("makes that conversation when the page opens on such a bot", async () => {
  mount([sentToMember()], true);
  await vi.waitFor(() => expect(state.bots[0]!.threadId).toBe("B-mine"));
  expect(madeConversation()).toHaveLength(1);
});

it("opens the member's newest own conversation with its messages when they already have one", async () => {
  mount([sentToMember({ tasks: [{ threadId: "B-older", title: "Older", createdAt: 1, updatedAt: 2 }, { threadId: "B-newer", title: "Newer", createdAt: 1, updatedAt: 9 }, { threadId: "B-run", title: "Run", createdAt: 1, updatedAt: 20, routineRunId: "r" }] })]);
  flushSync(() => openBot(dispatch, state.bots[0]!, false));
  await vi.waitFor(() => expect(requests).toHaveBeenCalledWith("/api/bots/B/tasks/B-newer?messages=80", expect.objectContaining({ method: "POST" })));
  expect(madeConversation()).toHaveLength(0);
});

it("makes nothing for a bot the member can only view", () => {
  mount([sentToMember({ yourAccess: "view" })]);
  flushSync(() => openBot(dispatch, state.bots[0]!, false));
  expect(madeConversation()).toHaveLength(0);
  expect(state.selectedId).toBe("B");
});

it("opens a bot that has a conversation on screen as before", () => {
  mount([sentToMember({ threadId: "B-main", tasks: [{ threadId: "B-main", title: "Main", createdAt: 1 }] })], true);
  flushSync(() => openBot(dispatch, state.bots[0]!, false));
  expect(madeConversation()).toHaveLength(0);
  expect(requests.mock.calls.some(([path]) => String(path).startsWith("/api/bots/B/tasks/"))).toBe(false);
});
