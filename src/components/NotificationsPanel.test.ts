import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadLocale, setLocale } from "@/lib/i18n";
import { initialState, StoreContext, type Bot } from "@/state/store";
import { ALL_BOTS, filterNotifications, READ_FILTERS, notificationBots, notificationBotForAvatar, notificationThreadName, NotificationsPanel, postNotificationRead } from "./NotificationsPanel";

const state = {
  bots: [{ id: "b1", threadId: "t-main", tasks: [{ threadId: "t-main", title: "Notification Pane" }, { threadId: "t-2", title: "Hotpatches" }] }],
  groups: [{ threadId: "g-main", name: "Mantis-email & co.", tasks: [{ threadId: "g-task", title: "Skill rollout" }] }],
};

describe("a row in the bell", () => {
  const scout: Bot = { id: "scout", threadId: "main", name: "Scout", title: "", description: "", notifications: true, color: "green", unread: false, modelSelection: { instanceId: "fake", model: "m" }, messages: [],
    tasks: [{ threadId: "main", title: "Main", createdAt: 1 }, { threadId: "work", title: "@CoS · work", createdAt: 2 }] };
  const entry = (threadId: string) => ({ id: threadId, at: 1, read: true, kind: "done" as const, botId: "scout", botName: "Scout", threadId, title: "Scout finished", body: "Done" });
  function click(threadId: string) {
    const dispatch = vi.fn();
    const rows: ReactElement<{ onOpen: () => void }>[] = [];
    const walk = (node: ReactNode) => Children.forEach(node, (child) => {
      if (!isValidElement<{ children?: ReactNode; onOpen?: () => void }>(child)) return;
      if (child.props.onOpen) rows.push(child as ReactElement<{ onOpen: () => void }>);
      walk(child.props.children);
    });
    const state = { ...initialState, bots: [scout], notifications: [entry(threadId)] };
    function Capture() { walk(NotificationsPanel()); return null; }
    renderToStaticMarkup(createElement(StoreContext.Provider, { value: { state, dispatch } as never }, createElement(Capture)));
    rows[0]!.props.onOpen();
    return dispatch.mock.calls.map(([action]) => action);
  }

  it("lands on a thread another bot opened, and reveals its row in the sidebar", () => {
    const actions = click("work");
    expect(actions).toContainEqual({ type: "switchTask", botId: "scout", threadId: "work" });
    expect(actions).toContainEqual({ type: "revealThread", threadId: "work" });
  });

  it("says so when that thread is gone, never landing silently on another chat", () => {
    expect(click("deleted")).toContainEqual({ type: "notice", notice: { kind: "thread-gone", botName: "Scout" } });
  });
});

describe("a row stored before notifications spoke plain text", () => {
  const scout: Bot = { id: "scout", threadId: "main", name: "Scout", title: "", description: "", notifications: true, color: "green", unread: false, modelSelection: { instanceId: "fake", model: "m" }, messages: [], tasks: [] };
  it("shows its Markdown as the readable line", () => {
    const state = { ...initialState, bots: [scout], notifications: [{ id: "n1", at: 1, read: true, kind: "done" as const, botId: "scout", botName: "Scout", threadId: "main", title: "Scout finished", body: "**Facture reçue** — [voir](https://example.com)" }] };
    const html = renderToStaticMarkup(createElement(StoreContext.Provider, { value: { state, dispatch: vi.fn() } as never }, createElement(NotificationsPanel)));
    expect(html).toContain("Facture reçue — voir");
    expect(html).not.toContain("**");
  });
});

describe("the header of the 300 px panel", () => {
  const scout: Bot = { id: "scout", threadId: "main", name: "Scout", title: "", description: "", notifications: true, color: "green", unread: false, modelSelection: { instanceId: "fake", model: "m" }, messages: [], tasks: [] };
  const unread = (id: string) => ({ id, at: 1, read: false, kind: "done" as const, botId: "scout", botName: "Scout", threadId: "main", title: "Scout finished", body: "Done" });
  const state = { ...initialState, bots: [scout], notifications: [unread("n1"), unread("n2"), unread("n3")] };
  const markup = (dispatch = vi.fn()) =>
    renderToStaticMarkup(createElement(StoreContext.Provider, { value: { state, dispatch } as never }, createElement(NotificationsPanel)));
  afterEach(() => { setLocale("en"); });

  it("keeps the longest Mark all read words out of the row: a labelled icon button beside pin and close", async () => {
    await loadLocale("pl");
    const html = markup();
    const markAll = /<button[^>]*data-notifications-mark-all[^>]*>([\s\S]*?)<\/button>/.exec(html);
    expect(markAll, "the header has a Mark all read button").not.toBeNull();
    expect(markAll![0]).toContain('aria-label="Oznacz wszystkie jako przeczytane"');
    expect(markAll![0]).toContain('title="Oznacz wszystkie jako przeczytane"');
    expect(markAll![1].replace(/<svg[\s\S]*?<\/svg>/g, ""), "only the icon shows").toBe("");
    expect(markAll![0]).toContain("size-[26px] shrink-0");
  });

  it("lets the title give way with an ellipsis and keeps its words in a tooltip", async () => {
    await loadLocale("pl");
    const heading = /<span[^>]*data-notifications-heading[^>]*>/.exec(markup())![0];
    expect(heading).toContain("min-w-0 flex-1 truncate");
    expect(heading).toContain('title="Powiadomienia · Nieprzeczytane: 3"');
  });

  it("marks every line read from the icon button", () => {
    const dispatch = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    let markAll: (() => void) | undefined;
    const walk = (node: ReactNode) => Children.forEach(node, (child) => {
      if (!isValidElement<{ children?: ReactNode; onClick?: () => void; "data-notifications-mark-all"?: boolean }>(child)) return;
      if (child.props["data-notifications-mark-all"]) markAll = child.props.onClick;
      walk(child.props.children);
    });
    function Capture() { walk(NotificationsPanel()); return null; }
    renderToStaticMarkup(createElement(StoreContext.Provider, { value: { state, dispatch } as never }, createElement(Capture)));
    markAll!();
    expect(dispatch).toHaveBeenCalledWith({ type: "notificationsMarkAllRead" });
    vi.unstubAllGlobals();
  });
});

describe("notificationThreadName", () => {
  it("finds a bot task title", () => {
    expect(notificationThreadName({ botId: "b1", threadId: "t-2" }, state)).toBe("Hotpatches");
  });
  it("finds a room task title, else the room name", () => {
    expect(notificationThreadName({ botId: "b1", threadId: "g-task" }, state)).toBe("Skill rollout");
    expect(notificationThreadName({ botId: "b1", threadId: "g-main" }, state)).toBe("Mantis-email & co.");
  });
  it("returns null for an unknown thread", () => {
    expect(notificationThreadName({ botId: "b1", threadId: "gone" }, state)).toBeNull();
  });
});

describe("bot filter", () => {
  const rows = [
    { botId: "b2", botName: "Dev" },
    { botId: "b1", botName: "Claw1" },
    { botId: "b2", botName: "Dev" },
  ];
  it("lists each bot once, sorted by name", () => {
    expect(notificationBots(rows)).toEqual([{ id: "b1", name: "Claw1" }, { id: "b2", name: "Dev" }]);
  });
  it("filters to one bot, or returns everything for all", () => {
    expect(filterNotifications(rows, "b2")).toHaveLength(2);
    expect(filterNotifications(rows, ALL_BOTS)).toHaveLength(3);
    expect(filterNotifications(rows, "none")).toHaveLength(0);
  });
});

describe("read-state filter", () => {
  const rows = [
    { botId: "b1", read: false },
    { botId: "b1", read: true },
    { botId: "b2", read: false },
    { botId: "b2", read: true },
    { botId: "b2", read: true },
  ];
  it("offers unread, read and all, with all first", () => {
    expect(READ_FILTERS).toEqual(["all", "unread", "read"]);
  });
  it("filters by read state, and everything for all", () => {
    expect(filterNotifications(rows, ALL_BOTS, "unread")).toHaveLength(2);
    expect(filterNotifications(rows, ALL_BOTS, "read")).toHaveLength(3);
    expect(filterNotifications(rows, ALL_BOTS, "all")).toHaveLength(5);
  });
  it("combines with the bot filter", () => {
    expect(filterNotifications(rows, "b2", "read")).toHaveLength(2);
    expect(filterNotifications(rows, "b1", "unread")).toHaveLength(1);
  });
});

describe("the read-state choice in the panel", () => {
  const scout: Bot = { id: "scout", threadId: "main", name: "Scout", title: "", description: "", notifications: true, color: "green", unread: false, modelSelection: { instanceId: "fake", model: "m" }, messages: [], tasks: [] };
  const entry = (id: string, read: boolean) => ({ id, at: 1, read, kind: "done" as const, botId: "scout", botName: "Scout", threadId: "main", title: `Title ${id}`, body: "Done" });
  const markup = (notifications: ReturnType<typeof entry>[]) =>
    renderToStaticMarkup(createElement(StoreContext.Provider, { value: { state: { ...initialState, bots: [scout], notifications }, dispatch: vi.fn() } as never }, createElement(NotificationsPanel)));

  it("starts on All with the three choices and shows read and unread rows", () => {
    const html = markup([entry("a", false), entry("b", true)]);
    expect(html).toContain('aria-label="Filter notifications by read state"');
    expect(html).toContain("data-notifications-read-filter");
    expect(html).toMatch(/<option value="all" selected="">All<\/option>/);
    expect(html).toContain(">Unread</option>");
    expect(html).toContain(">Read</option>");
    expect(html).toContain("Title a");
    expect(html).toContain("Title b");
  });
});

describe("notificationBotForAvatar", () => {
  const bots = [{ id: "a" }, { id: "b" }];
  it("finds the bot that sent the notification", () => {
    expect(notificationBotForAvatar({ botId: "b" }, bots)).toBe(bots[1]);
  });
  it("returns null for workspace events or deleted bots", () => {
    expect(notificationBotForAvatar({ botId: "gone" }, bots)).toBeNull();
  });
});

describe("postNotificationRead", () => {
  afterEach(() => vi.unstubAllGlobals());
  const reply = (ok: boolean, body: unknown = {}) => ({ ok, json: async () => body });

  it("does nothing more when the server accepts the request", async () => {
    const fetchMock = vi.fn().mockResolvedValue(reply(true));
    vi.stubGlobal("fetch", fetchMock);
    const dispatch = vi.fn();
    await postNotificationRead("/api/notifications/read-all", dispatch);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("reloads the feed from the server after an HTTP error", async () => {
    const feed = [{ id: "n1" }];
    const fetchMock = vi.fn().mockResolvedValueOnce(reply(false)).mockResolvedValueOnce(reply(true, { notifications: feed }));
    vi.stubGlobal("fetch", fetchMock);
    const dispatch = vi.fn();
    await postNotificationRead("/api/notifications/n1/read", dispatch);
    expect(dispatch).toHaveBeenCalledWith({ type: "notificationsHydrated", notifications: feed });
  });

  it("reloads the feed after a network error, and stays quiet if that fails too", async () => {
    const feed = [{ id: "n1" }];
    const dispatch = vi.fn();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(reply(true, { notifications: feed })));
    await postNotificationRead("/api/notifications/n1/read", dispatch);
    expect(dispatch).toHaveBeenCalledWith({ type: "notificationsHydrated", notifications: feed });
    dispatch.mockClear();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    await expect(postNotificationRead("/api/notifications/n1/read", dispatch)).resolves.toBeUndefined();
    expect(dispatch).not.toHaveBeenCalled();
  });
});
