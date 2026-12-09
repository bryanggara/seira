// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "@/lib/i18n";
import { openWhiteboardFor } from "@/lib/whiteboard-open";
import type { Message } from "@/state/store";

const f = vi.hoisted(() => ({ calls: [] as Array<{ path: string; method?: string }>, fail: false, restored: { restored: 2, skipped: 1 } }));
vi.mock("@/state/api", async (original) => ({
  ...await original<typeof import("@/state/api")>(),
  api: vi.fn(async (path: string, init?: { method?: string }) => {
    f.calls.push({ path, method: init?.method });
    if (f.fail) throw new Error("no");
    return f.restored;
  }),
}));

const { RichMessageRow, richRowKind } = await import("../RichMessageRow");

const CARD = { boardId: "wb1", title: "Launch plan", page: "p1", seq: 7, writeId: "w1", added: 3, changed: 2, removed: 0 };
const message = (card: Record<string, unknown> = {}) => ({ id: "m1", role: "bot", kind: "text", text: "I drew on the whiteboard.", whiteboardCard: { ...CARD, ...card } }) as unknown as Message;

let observed: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
let host: HTMLDivElement;
let root: Root;
const q = (selector: string) => host.querySelector<HTMLElement>(selector);
const button = (name: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((one) => one.textContent === name);
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const render = async (message_: Message, room = false) => {
  await act(async () => { root.render(createElement(RichMessageRow, { botId: "kiwi", botName: "Kiwi", threadId: "t-kiwi", message: message_, room })); });
  await settle();
};

beforeEach(() => {
  setLocale("en");
  f.calls = []; f.fail = false; observed = [];
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) { observed.push(callback); }
    observe() {}
    disconnect() {}
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("WhiteboardCard", () => {
  it("draws a message with a whiteboard card as a widget row with the title and the counts in words", async () => {
    expect(richRowKind(message())).toBe("widget");
    await render(message());
    const card = q("[data-whiteboard-card='wb1']")!;
    expect(card.textContent).toContain("Launch plan");
    expect(card.textContent).toContain("3 added, 2 changed");
    expect(card.textContent).not.toMatch(/removed/);
    expect(card.textContent).not.toMatch(/wb1|\/api|seq/);
  });

  it("loads the thumbnail only after the card scrolls into view (AC-56)", async () => {
    await render(message());
    expect(q("img")).toBeNull();
    await act(async () => { for (const callback of observed) callback([{ isIntersecting: false }]); });
    expect(q("img")).toBeNull();
    await act(async () => { for (const callback of observed) callback([{ isIntersecting: true }]); });
    expect(q("img")!.getAttribute("src")).toMatch(/^\/api\/whiteboards\/wb1\/thumbnail\?theme=(dark|light)&seq=7$/);
  });

  it("opens the whiteboard in the page pane of the chat", async () => {
    await render(message({ page: "p2" }));
    await act(async () => { button("Open")!.click(); });
    expect(openWhiteboardFor("t-kiwi")).toEqual({ boardId: "wb1", page: "p2" });
  });

  it("undoes in one request with no dialog and says what came back and what stays (AC-25)", async () => {
    await render(message());
    await act(async () => { button("Undo")!.click(); });
    await settle();
    expect(f.calls).toEqual([{ path: "/api/whiteboards/writes/w1/undo", method: "POST" }]);
    expect(document.querySelector("[role=dialog], [role=alertdialog]")).toBeNull();
    expect(q("[role=status]")!.textContent).toBe("Restored 2. 1 changed since, so they stay.");
    expect(button("Undo")).toBeUndefined();
  });

  it("shows the outcome of an undo that the server already recorded, with no Undo button", async () => {
    await render(message({ undone: { restored: 3, skipped: 0 } }));
    expect(q("[role=status]")!.textContent).toBe("Restored 3.");
    expect(button("Undo")).toBeUndefined();
  });

  it("says so in plain words when the undo fails, and keeps the button", async () => {
    f.fail = true;
    await render(message());
    await act(async () => { button("Undo")!.click(); });
    await settle();
    expect(q("[role=alert]")!.textContent).toBe("Couldn't undo this change.");
    expect(button("Undo")).toBeDefined();
  });

  it("gives a person who can only look no Undo", async () => {
    await render(message(), true);
    expect(button("Undo")).toBeUndefined();
    expect(button("Open")).toBeDefined();
  });

  it("keeps a message without a whiteboard card as a plain text row, so a client with no whiteboard support shows its text (AC-46)", () => {
    const plain = { id: "m2", role: "bot", kind: "text", text: "I drew on the whiteboard." } as unknown as Message;
    expect(richRowKind(plain)).toBe("text");
  });

  it("shows the message text when the card cannot be drawn, with no error on screen (AC-46)", async () => {
    const broken = { ...CARD, get title(): string { throw new Error("unreadable card"); } };
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await render({ id: "m3", role: "bot", kind: "text", text: "I drew on the whiteboard.", whiteboardCard: broken } as unknown as Message);
    spy.mockRestore();
    expect(host.textContent).toContain("I drew on the whiteboard.");
    expect(q("[data-whiteboard-card]")).toBeNull();
    expect(q("[role=alert]")).toBeNull();
  });
});
