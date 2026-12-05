import { rmSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import type { ModelSelection } from "./contracts.ts";
import { messagePages } from "./host/message-pages.ts";
import { PublicError } from "./public-error.ts";
import { Store, type Message } from "./store.ts";
import { continuedThread, rememberSpeakerThread, requestThreadOf, speakerThreadFor, threadRootFor, withReplyCounts } from "./thread-membership.ts";

const sonnet: ModelSelection = { instanceId: "claude", model: "claude-sonnet-5" };

const line = (id: string, extra: Partial<Message> = {}): Message => ({ id, role: "user", kind: "text", text: `line ${id}`, at: 1, ...extra });

describe("threadRootFor", () => {
  const log = [
    line("root"),
    line("quote", { replyToId: "root" }),
    line("reply", { threadRootId: "root" }),
    line("tool", { role: "bot", kind: "activity", text: undefined }),
    line("blank", { text: "  " }),
  ];

  it("keeps a line outside any thread when nothing names one", () => {
    expect(threadRootFor(log, undefined)).toBeUndefined();
    expect(threadRootFor(log, null)).toBeUndefined();
    expect(threadRootFor(log, "")).toBeUndefined();
  });

  it("starts a thread on the message it names", () => {
    expect(threadRootFor(log, "root")).toBe("root");
    expect(threadRootFor(log, "quote")).toBe("quote");
  });

  it("joins the root of the thread when it names a reply, so a thread has one level", () => {
    expect(threadRootFor(log, "reply")).toBe("root");
  });

  it("joins the thread of the message it quotes when it names no thread", () => {
    expect(threadRootFor(log, undefined, log[2])).toBe("root");
    expect(threadRootFor(log, undefined, log[1])).toBeUndefined();
    expect(threadRootFor(log, undefined, log[0])).toBeUndefined();
  });

  it("lets a named thread win over the thread of the quoted message", () => {
    expect(threadRootFor(log, "quote", log[2])).toBe("quote");
  });

  it.each([
    ["an unknown id", "missing", 404],
    ["a step that is not a conversation line", "tool", 404],
    ["a line with no text", "blank", 404],
    ["a value that is not an id", 7, 400],
  ])("refuses %s", (_name, value, status) => {
    const failure = (() => { try { threadRootFor(log, value); } catch (error) { return error; } })();
    expect(failure).toBeInstanceOf(PublicError);
    expect((failure as PublicError).status).toBe(status);
  });
});

describe("withReplyCounts", () => {
  it("adds replyCount to the roots that have replies and leaves every other line as it is", () => {
    const page = [line("a"), line("b"), line("c", { threadRootId: "a" })];
    const out = withReplyCounts("t", page, () => new Map([["a", 2]]));
    expect(out[0]).toEqual({ ...page[0], replyCount: 2 });
    expect(out[1]).toBe(page[1]);
    expect(out[2]).toBe(page[2]);
    expect(page[0]).not.toHaveProperty("replyCount");
  });

  it("returns the same list when no line has replies", () => {
    const page = [line("a"), line("b", { replyToId: "a" })];
    expect(withReplyCounts("t", page, () => new Map())).toBe(page);
  });
});

describe("thread membership in a stored conversation", () => {
  beforeEach(() => rmSync(DATA_DIR, { recursive: true, force: true }));

  function seeded() {
    const store = new Store(() => sonnet);
    const bot = store.createBot({ name: "Scout" });
    const elsewhere = store.createBot({ name: "Other" });
    const add = (extra: Partial<Message>, threadId = bot.threadId) => store.appendMessage(threadId, { role: "user", kind: "text", text: "x", ...extra });
    const root = add({ text: "root" });
    const quote = add({ text: "quote", replyToId: root.id });
    const first = add({ text: "first", threadRootId: root.id });
    const second = add({ text: "second", threadRootId: root.id, replyToId: first.id });
    const later = add({ text: "later" });
    add({ text: "same id, other conversation", threadRootId: root.id }, elsewhere.threadId);
    return { store, threadId: bot.threadId, root, quote, first, second, later, pages: messagePages(store) };
  }

  const counted = (messages: unknown) => Object.fromEntries((messages as Message[]).map((message) => [message.text, message.replyCount]));

  it("returns the reply count on the root, in every way a page is read", () => {
    const { threadId, root, later, pages } = seeded();
    const expected = { root: 2, quote: undefined, first: undefined, second: undefined, later: undefined };
    expect(counted(pages.messagePage(threadId, undefined).messages)).toEqual(expected);
    expect(counted(pages.messagePage(threadId, 50).messages)).toEqual(expected);
    expect(counted(pages.messagePage(threadId, 50, later.id).messages)).toEqual(expected);
    expect(counted(pages.messageWindow(threadId, root.id, 3)!.messages)).toMatchObject({ root: 2 });
  });

  it("counts a thread that spans pages, and keeps the stored rows free of the count", () => {
    const { store, threadId, root, later, pages } = seeded();
    const tail = pages.messagePage(threadId, 2).messages as Message[];
    expect(tail.map((message) => message.text)).toEqual(["second", "later"]);
    expect(tail.every((message) => message.replyCount === undefined)).toBe(true);
    const withRoot = pages.messageWindow(threadId, later.id, 5)!.messages as Message[];
    expect(withRoot.find((message) => message.id === root.id)?.replyCount).toBe(2);
    expect(store.messagesFor(threadId).find((message) => message.id === root.id)).not.toHaveProperty("replyCount");
  });

  it("loads old rows and quote-replies unchanged", () => {
    const { threadId, quote, later, pages } = seeded();
    const byId = new Map((pages.messagePage(threadId, 50).messages as Message[]).map((message) => [message.id, message]));
    for (const id of [quote.id, later.id]) {
      expect(byId.get(id)).toEqual(expect.objectContaining({ id }));
      expect(byId.get(id)).not.toHaveProperty("threadRootId");
      expect(byId.get(id)).not.toHaveProperty("replyCount");
    }
    expect(byId.get(quote.id)?.replyToId).toBeDefined();
  });
});

describe("speakerThreadFor", () => {
  it("joins the lines of a speaker that answers in a thread, for the kinds a person can reply to", () => {
    const speaker = { botId: "a" }, other = { botId: "b" };
    rememberSpeakerThread(speaker, "root");
    rememberSpeakerThread(other, undefined);
    expect(speakerThreadFor(speaker, "text")).toEqual({ threadRootId: "root" });
    expect(speakerThreadFor(speaker, "activity")).toEqual({});
    expect(speakerThreadFor(other, "text")).toEqual({});
    expect(speakerThreadFor(undefined, "text")).toEqual({});
  });
});

describe("requestThreadOf and continuedThread", () => {
  const log = [line("root"), line("ask", { threadRootId: "root" }), line("room")];

  it("keeps the thread of a request line that is a reply in that thread, and nothing for a room line or a server prompt", () => {
    expect(requestThreadOf(log[1], "root")).toEqual({ rootId: "root", messageId: "ask" });
    expect(requestThreadOf(log[2], undefined)).toBeUndefined();
    expect(requestThreadOf(undefined, "root")).toBeUndefined();
    expect(requestThreadOf(log[2], "root")).toBeUndefined();
  });

  it("gives the continuation the thread only while its request line is a person's line of that thread", () => {
    expect(continuedThread(log, { rootId: "root", messageId: "ask" })).toBe("root");
    expect(continuedThread(log, undefined)).toBeUndefined();
    expect(continuedThread(log, { rootId: "other", messageId: "ask" })).toBeUndefined();
    expect(continuedThread(log.filter((message) => message.id !== "ask"), { rootId: "root", messageId: "ask" })).toBeUndefined();
    expect(continuedThread([line("root"), line("ask", { threadRootId: "root", role: "bot" })], { rootId: "root", messageId: "ask" })).toBeUndefined();
  });
});
