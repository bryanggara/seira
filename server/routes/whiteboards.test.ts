import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BotAccessLevel } from "../../shared/bot-access.ts";
import * as render from "../../shared/whiteboard-render.ts";
import { WHITEBOARD_LIMITS, type WhiteboardElement } from "../../shared/whiteboard.ts";
import type { VisibleSet } from "../bot-visibility.ts";
import { createWhiteboardHost, type WhiteboardHost } from "../host/whiteboard-host.ts";
import { requiredScope, type RequestAuth } from "../request-auth.ts";
import { createWhiteboardRoutes } from "./whiteboards.ts";
import { PASS, type RouteContext } from "./table.ts";

vi.mock("../../shared/whiteboard-render.ts", async (original) => {
  const real = await original<typeof import("../../shared/whiteboard-render.ts")>();
  return { ...real, renderBoardSvg: vi.fn(real.renderBoardSvg) };
});

const sticky = (extra: Record<string, unknown> = {}) => ({ type: "sticky", x: 0, y: 0, w: 100, h: 80, text: "note", color: "yellow", ...extra });
const add = (extra: Record<string, unknown> = {}) => ({ op: "add", element: sticky(extra) });

interface Reply { status: number; body?: any; headers?: Record<string, string>; text?: string }

describe("the whiteboard routes", () => {
  let host: WhiteboardHost;
  let hidden: string[];
  let levels: Record<string, BotAccessLevel>;
  let rooms: Record<string, string[]>;
  let usable: Record<string, string[]>;
  beforeEach(() => {
    hidden = [];
    levels = {};
    rooms = { "t-room": ["bot-a", "bot-b"] };
    usable = { "t-1": ["mine.png"] };
    host = createWhiteboardHost({ dataDir: ":memory:", emit: () => {} });
    vi.mocked(render.renderBoardSvg).mockClear();
  });
  afterEach(() => host.close());

  const visible = {
    everything: false,
    thread: (id: string) => !hidden.includes(id),
    level: (id: string) => levels[id] ?? "chat",
  } as unknown as VisibleSet;
  const route = createWhiteboardRoutes({
    host: () => host,
    visible: () => visible,
    threadBots: (threadId) => rooms[threadId] ?? (threadId.startsWith("t-") && threadId !== "t-gone" ? [`bot-${threadId.slice(2)}`] : []),
    person: () => "p_rama",
    attachmentAllowed: (_auth, threadId, name) => (usable[threadId] ?? []).includes(name) || host.list(threadId).some((board) => host.store.hasAttachment(board.id, name)),
    saveImage: async (bytes) => {
      if (bytes.byteLength === 0) throw new Error("empty");
      return `up-${bytes.byteLength}.png`;
    },
  });
  const auth = { kind: "loopback", scopes: ["admin", "client"] } as RequestAuth;

  const call = async (method: string, path: string, body: unknown = {}, headers: Record<string, string> = {}): Promise<Reply & { out: unknown }> => {
    const reply: Reply = { status: 0 };
    const res = {
      writeHead: (status: number, sent: Record<string, string>) => { reply.status = status; reply.headers = sent; },
      end: (text?: string) => { if (text !== undefined) reply.text = text; },
      headersSent: false,
    } as unknown as ServerResponse;
    const out = await route({
      req: { headers } as unknown as IncomingMessage, res, url: new URL(path, "http://127.0.0.1"), path: path.split("?")[0]!, method, auth,
      readBody: (async () => body) as RouteContext["readBody"],
      json: ((_res: ServerResponse, status: number, sent: unknown) => { reply.status = status; reply.body = sent; }) as RouteContext["json"],
    });
    return { out, ...reply };
  };
  const create = async (threadId = "t-1") => (await call("POST", "/api/whiteboards", { threadId })).body.id as string;
  const write = (id: string, ops: unknown[]) => call("POST", `/api/whiteboards/${id}/write`, { ops });

  const upload = async (path: string, mime: string, bytes: Buffer, declared?: number) => {
    const reply: Reply = { status: 0 };
    const req = Object.assign(new EventEmitter(), {
      headers: { "content-type": mime, ...(declared !== undefined ? { "content-length": String(declared) } : {}) },
      resume: () => {},
    }) as unknown as IncomingMessage;
    const pending = route({
      req, res: {} as ServerResponse, url: new URL(path, "http://127.0.0.1"), path, method: "POST", auth,
      readBody: (async () => ({})) as RouteContext["readBody"],
      json: ((_res: ServerResponse, status: number, sent: unknown) => { reply.status = status; reply.body = sent; }) as RouteContext["json"],
    });
    await new Promise((resolve) => setImmediate(resolve));
    if (bytes.byteLength > 0) (req as unknown as EventEmitter).emit("data", bytes);
    (req as unknown as EventEmitter).emit("end");
    await pending;
    return reply;
  };

  it("stores an uploaded picture and lets a write of that board use it", async () => {
    const id = await create("t-1");
    const stored = await upload(`/api/whiteboards/${id}/images`, "image/png", Buffer.alloc(40));
    expect(stored.status).toBe(201);
    const attachment = stored.body.attachment as string;
    const picture = [{ op: "add", element: { type: "image", x: 0, y: 0, w: 50, h: 50, alt: "", attachment } }];
    expect((await write(id, picture)).status).toBe(200);
    const other = await create("t-2");
    expect((await write(other, picture)).status).toBe(409);
  });

  it("refuses a picture upload that is too big, not a picture, or from a person who may not edit", async () => {
    const id = await create("t-1");
    expect((await upload(`/api/whiteboards/${id}/images`, "image/png", Buffer.alloc(8), 11 * 1024 * 1024)).status).toBe(413);
    expect((await upload(`/api/whiteboards/${id}/images`, "text/html", Buffer.alloc(8))).status).toBe(400);
    expect((await upload(`/api/whiteboards/${id}/images`, "image/png", Buffer.alloc(0))).status).toBe(400);
    levels["bot-1"] = "view";
    expect((await upload(`/api/whiteboards/${id}/images`, "image/png", Buffer.alloc(8))).status).toBe(403);
  });

  it("refuses a picture upload for a board of a conversation the person cannot see, and notes no picture", async () => {
    const id = await create("t-1");
    hidden = ["t-1"];
    expect((await upload(`/api/whiteboards/${id}/images`, "image/png", Buffer.alloc(8))).status).toBe(404);
    expect(host.threadsUsingAttachment("up-8.png")).toEqual([]);
  });

  it("takes a picture only when a message of the same conversation uses its file", async () => {
    const id = await create("t-1");
    const picture = (attachment: string) => [{ op: "add", element: { type: "image", x: 0, y: 0, w: 50, h: 50, alt: "", attachment } }];
    expect((await write(id, picture("mine.png"))).status).toBe(200);
    for (const name of ["avatar.png", "other-thread.png", "../avatar.png"]) {
      const refused = await write(id, picture(name));
      expect(refused.status, name).toBe(409);
      expect(refused.body.refused[0].code, name).toBe("whiteboard_shape");
    }
  });

  it("leaves other paths alone", async () => {
    expect((await call("GET", "/api/workflows")).out).toBe(PASS);
    expect((await call("GET", "/api/whiteboards/a/b/c")).out).toBe(PASS);
    expect((await call("GET", "/api/whiteboards/a/pages//svg")).out).toBe(PASS);
  });

  it("creates a board in a thread and lists the boards of that thread", async () => {
    const made = await call("POST", "/api/whiteboards", { threadId: "t-1", title: "Plan" });
    expect(made).toMatchObject({ status: 201, body: { threadId: "t-1", title: "Plan", seq: 0, createdBy: { kind: "person", id: "p_rama" } } });
    await call("POST", "/api/whiteboards", { threadId: "t-2" });
    const list = await call("GET", "/api/whiteboards?threadId=t-1");
    expect(list.body.whiteboards.map((one: { id: string }) => one.id)).toEqual([made.body.id]);
    expect((await call("GET", "/api/whiteboards")).status).toBe(400);
    expect((await call("POST", "/api/whiteboards", {})).status).toBe(400);
  });

  it("writes, reads a page and answers with the result of the write", async () => {
    const id = await create();
    const out = await write(id, [add({ id: "a", text: "hello" }), add({ id: "b", x: 300 })]);
    expect(out).toMatchObject({ status: 200, body: { seq: 1, revs: { a: 1, b: 1 }, added: ["a", "b"], changed: [], removed: [], issues: [], moreIssues: 0 } });
    const board = await call("GET", `/api/whiteboards/${id}`);
    expect(board.body).toMatchObject({ id, page: "p1", seq: 1, elementCount: 2, claims: [] });
    expect(board.body.elements.map((el: WhiteboardElement) => el.id)).toEqual(["a", "b"]);
    expect((await call("GET", `/api/whiteboards/${id}?page=nope`)).status).toBe(404);
    expect((await call("GET", "/api/whiteboards/none")).body.code).toBe("whiteboard_not_found");
  });

  it("refuses a whole write when an ifRev is stale, changes nothing, and returns each refused op with the stored element (AC-02)", async () => {
    const id = await create();
    await write(id, [add({ id: "a" }), add({ id: "b", x: 300 })]);
    await write(id, [{ op: "update", id: "a", set: { text: "newer" } }]);
    const out = await write(id, [{ op: "update", id: "b", set: { text: "ok" } }, { op: "update", id: "a", ifRev: 1, set: { text: "stale" } }]);
    expect(out.status).toBe(409);
    expect(out.body.refused).toHaveLength(1);
    expect(out.body.refused[0]).toMatchObject({ index: 1, id: "a", code: "whiteboard_changed", stored: { id: "a", rev: 2, text: "newer" } });
    const changes = await call("GET", `/api/whiteboards/${id}/changes?since=2`);
    expect(changes.body).toMatchObject({ seq: 2, elements: [], removed: [] });
    const board = await call("GET", `/api/whiteboards/${id}`);
    expect(board.body.elements.find((el: WhiteboardElement) => el.id === "b")).toMatchObject({ text: "note", rev: 1 });
  });

  it("gives every refused op its own reason", async () => {
    const id = await create();
    const out = await write(id, [add({ page: "nope" }), { op: "delete", id: "ghost" }]);
    expect(out.status).toBe(409);
    expect(out.body.refused.map((one: { code: string }) => one.code)).toEqual(["whiteboard_page_missing", "whiteboard_unknown_element"]);
    expect((await write("none", [add()])).status).toBe(404);
  });

  it("answers the changes since a seq, and a resync when the seq is older than the kept changes (AC-04)", async () => {
    const id = await create();
    await write(id, [add({ id: "a" }), add({ id: "b", x: 300 })]);
    await write(id, [{ op: "delete", id: "a" }, add({ id: "c", x: 600 })]);
    const since = await call("GET", `/api/whiteboards/${id}/changes?since=1`);
    expect(since.status).toBe(200);
    expect(since.body).toMatchObject({ seq: 2, removed: ["a"] });
    expect(since.body.elements.map((el: WhiteboardElement) => el.id)).toEqual(["c"]);
    expect((await call("GET", `/api/whiteboards/${id}/changes?since=x`)).status).toBe(400);
    expect((await call("GET", `/api/whiteboards/none/changes?since=0`)).status).toBe(404);
    const store = host.store;
    for (let i = 0; i < WHITEBOARD_LIMITS.keptChanges + 1; i += 1) {
      store.commit(id, { upserts: [{ ...(store.state(id)!.elements.get("b") as WhiteboardElement), rev: i + 2 }], removed: [], now: Date.now() });
    }
    const resync = await call("GET", `/api/whiteboards/${id}/changes?since=2`);
    expect(resync.body).toMatchObject({ resync: true, code: "whiteboard_resync" });
    expect(resync.body.seq).toBeGreaterThan(2);
  });

  describe("who may see and change a board (AC-06, AC-08)", () => {
    it("shows a board only to a person who can see its thread", async () => {
      const id = await create("t-1");
      hidden = ["t-1"];
      for (const [method, path] of [
        ["GET", `/api/whiteboards/${id}`], ["GET", `/api/whiteboards/${id}/changes?since=0`], ["GET", `/api/whiteboards/${id}/thumbnail`],
        ["GET", `/api/whiteboards/${id}/pages/p1/svg`], ["GET", "/api/whiteboards?threadId=t-1"],
      ] as const) expect((await call(method, path)).status, `${method} ${path}`).toBe(404);
      expect((await write(id, [add()])).status).toBe(404);
      expect((await call("POST", "/api/whiteboards", { threadId: "t-1" })).status).toBe(404);
      hidden = [];
      expect((await call("GET", `/api/whiteboards/${id}`)).status).toBe(200);
    });

    it("refuses a person with view access every change, and still lets them read", async () => {
      const id = await create("t-1");
      const done = (await write(id, [add({ id: "a" })])).body;
      levels["bot-1"] = "view";
      for (const [method, path, body] of [
        ["POST", "/api/whiteboards", { threadId: "t-1" }], ["POST", `/api/whiteboards/${id}/write`, { ops: [add()] }], ["PATCH", `/api/whiteboards/${id}`, { title: "x" }],
        ["DELETE", `/api/whiteboards/${id}`, {}], ["POST", `/api/whiteboards/${id}/restore`, {}], ["POST", `/api/whiteboards/${id}/typing`, { id: "a" }],
        ["POST", `/api/whiteboards/writes/${done.writeId}/undo`, {}],
      ] as const) {
        const out = await call(method, path, body);
        expect(out, `${method} ${path}`).toMatchObject({ status: 403, body: { code: "whiteboard_read_only" } });
      }
      expect(JSON.stringify((await call("GET", `/api/whiteboards/${id}`)).body)).toContain("elements");
      expect((await call("GET", `/api/whiteboards/${id}/thumbnail`)).status).toBe(200);
      expect(host.summary(id)).toMatchObject({ seq: 1, title: "Whiteboard" });
    });

    it("needs chat access to every bot of a room, and refuses a thread with no bot", async () => {
      const id = await create("t-room");
      levels["bot-b"] = "view";
      expect((await write(id, [add()])).status).toBe(403);
      levels["bot-b"] = "chat";
      expect((await write(id, [add()])).status).toBe(200);
      levels["bot-a"] = "none";
      expect((await write(id, [add({ x: 500 })])).status).toBe(404);
      expect((await call("POST", "/api/whiteboards", { threadId: "t-gone" })).status).toBe(404);
    });

    it("writes the person as the author of the change", async () => {
      const id = await create();
      await write(id, [add({ id: "a" })]);
      const board = await call("GET", `/api/whiteboards/${id}`);
      expect(board.body.elements[0].by).toEqual({ kind: "person", id: "p_rama" });
    });

    it("makes a route for a phone only for reading", () => {
      for (const path of ["/api/whiteboards", "/api/whiteboards/b1", "/api/whiteboards/b1/changes", "/api/whiteboards/b1/thumbnail", "/api/whiteboards/b1/pages/p1/svg"]) {
        expect(requiredScope("GET", path), path).toBe("client");
      }
      for (const [method, path] of [["POST", "/api/whiteboards"], ["POST", "/api/whiteboards/b1/write"], ["PATCH", "/api/whiteboards/b1"], ["DELETE", "/api/whiteboards/b1"], ["POST", "/api/whiteboards/writes/w/undo"]]) {
        expect(requiredScope(method!, path!), `${method} ${path}`).toBe("admin");
      }
    });
  });

  describe("the picture of a page and the thumbnail (AC-44, AC-56)", () => {
    it("serves what renderBoardSvg returns for the page, with safe headers", async () => {
      const id = await create();
      await write(id, [add({ id: "a", text: "hello" }), add({ id: "b", x: 300, text: "world" })]);
      const reply = await call("GET", `/api/whiteboards/${id}/pages/p1/svg`);
      const expected = render.renderBoardSvg(host.store.pageElements(id, "p1"), { theme: "light", imageUrl: (name) => `/api/attachments/${name}` });
      expect(reply.status).toBe(200);
      expect(reply.text).toBe(expected);
      expect(reply.headers).toMatchObject({ "content-type": "image/svg+xml; charset=utf-8", "x-content-type-options": "nosniff" });
      expect(reply.headers!["content-security-policy"]).toMatch(/default-src 'none'/);
      expect(reply.headers!["content-security-policy"]).toMatch(/sandbox/);
    });

    it("renders again only after the seq changes, and answers 304 for the same tag", async () => {
      const id = await create();
      await write(id, [add({ id: "a" })]);
      vi.mocked(render.renderBoardSvg).mockClear();
      const first = await call("GET", `/api/whiteboards/${id}/pages/p1/svg`);
      const second = await call("GET", `/api/whiteboards/${id}/pages/p1/svg`);
      expect(second.text).toBe(first.text);
      expect(render.renderBoardSvg).toHaveBeenCalledTimes(1);
      const tag = first.headers!.etag!;
      expect((await call("GET", `/api/whiteboards/${id}/pages/p1/svg`, {}, { "if-none-match": tag })).status).toBe(304);
      await write(id, [add({ id: "b", x: 300 })]);
      const third = await call("GET", `/api/whiteboards/${id}/pages/p1/svg`);
      expect(render.renderBoardSvg).toHaveBeenCalledTimes(2);
      expect(third.headers!.etag).not.toBe(tag);
      expect(third.text).not.toBe(first.text);
      await call("GET", `/api/whiteboards/${id}/pages/p1/svg?theme=dark`);
      expect(render.renderBoardSvg).toHaveBeenCalledTimes(3);
      expect(vi.mocked(render.renderBoardSvg).mock.calls.at(-1)![1]).toMatchObject({ theme: "dark" });
    });

    it("caps the thumbnail at 1,000 elements and uses the first page", async () => {
      const id = await create();
      for (let row = 0; row < 6; row += 1) {
        await write(id, Array.from({ length: 200 }, (_, i) => add({ id: `r${row}-${i}`, x: i * 120, y: row * 100, w: 100, h: 80, text: "" })));
      }
      expect(host.summary(id)!.elementCount).toBe(1_200);
      vi.mocked(render.renderBoardSvg).mockClear();
      const reply = await call("GET", `/api/whiteboards/${id}/thumbnail`);
      expect(reply.status).toBe(200);
      expect(reply.headers!["content-type"]).toBe("image/svg+xml; charset=utf-8");
      expect(vi.mocked(render.renderBoardSvg).mock.calls[0]![1]).toMatchObject({ maxElements: WHITEBOARD_LIMITS.thumbnailElements });
      await call("GET", `/api/whiteboards/${id}/thumbnail`);
      expect(render.renderBoardSvg).toHaveBeenCalledTimes(1);
    });

    it("answers a page that does not exist with 404", async () => {
      const id = await create();
      expect((await call("GET", `/api/whiteboards/${id}/pages/nope/svg`)).status).toBe(404);
    });
  });

  it("renames, sets a brand and edits the pages with one PATCH", async () => {
    const id = await create();
    const out = await call("PATCH", `/api/whiteboards/${id}`, { title: "Roadmap", brand: { name: "Acme", colors: { brand: "#112233", ink: "#000000" } }, pages: [{ id: "p1", name: "One" }, { name: "Two" }] });
    expect(out).toMatchObject({ status: 200, body: { title: "Roadmap", brand: { name: "Acme" } } });
    expect(out.body.pages.map((page: { name: string }) => page.name)).toEqual(["One", "Two"]);
    expect((await call("PATCH", `/api/whiteboards/${id}`, { brand: null })).body.brand).toBeUndefined();
    expect((await call("PATCH", `/api/whiteboards/${id}`, {})).status).toBe(400);
    expect((await call("PATCH", `/api/whiteboards/${id}`, { brand: { colors: { brand: "red" } } })).status).toBe(400);
    expect((await call("PATCH", `/api/whiteboards/${id}`, { brand: { colors: { favourite: "#112233" } } })).status).toBe(400);
    expect((await call("PATCH", `/api/whiteboards/${id}`, { title: " " })).status).toBe(400);
    expect((await call("PATCH", `/api/whiteboards/${id}`, { pages: [] })).status).toBe(409);
  });

  it("deletes a board at once and restores it", async () => {
    const id = await create();
    await write(id, [add({ id: "a" })]);
    expect(await call("DELETE", `/api/whiteboards/${id}`)).toMatchObject({ status: 200, body: { ok: true } });
    expect((await call("GET", `/api/whiteboards/${id}`)).status).toBe(404);
    expect((await call("GET", "/api/whiteboards?threadId=t-1")).body.whiteboards).toEqual([]);
    expect((await call("POST", `/api/whiteboards/${id}/restore`)).body).toMatchObject({ id, elementCount: 1 });
    expect((await call("GET", `/api/whiteboards/${id}`)).status).toBe(200);
    expect((await call("POST", `/api/whiteboards/${id}/restore`)).status).toBe(200);
    expect((await call("POST", "/api/whiteboards/none/restore")).status).toBe(404);
  });

  it("undoes one write and says how many elements it restored and skipped (AC-25 server half)", async () => {
    const id = await create();
    await write(id, [add({ id: "a" }), add({ id: "b", x: 300 })]);
    const second = (await write(id, [{ op: "update", id: "a", set: { text: "x" } }, { op: "update", id: "b", set: { text: "y" } }])).body;
    await write(id, [{ op: "update", id: "b", set: { text: "z" } }]);
    expect(await call("POST", `/api/whiteboards/writes/${second.writeId}/undo`)).toMatchObject({ status: 200, body: { restored: 1, skipped: 1 } });
    expect((await call("POST", `/api/whiteboards/writes/${second.writeId}/undo`)).status).toBe(409);
    expect((await call("POST", "/api/whiteboards/writes/none/undo")).status).toBe(404);
    const board = await call("GET", `/api/whiteboards/${id}`);
    expect(board.body.elements.map((el: { text: string }) => el.text)).toEqual(["note", "z"]);
  });

  it("marks a person typing in an element, so a bot write is refused for 30 seconds (AC-27 route half)", async () => {
    const id = await create();
    await write(id, [add({ id: "a" })]);
    expect(await call("POST", `/api/whiteboards/${id}/typing`, { id: "a" })).toMatchObject({ status: 200, body: { ok: true } });
    expect((await call("POST", `/api/whiteboards/${id}/typing`, { id: "ghost" })).status).toBe(404);
    expect((await call("POST", `/api/whiteboards/${id}/typing`, {})).status).toBe(400);
    expect(host.write(id, { ops: [{ op: "update", id: "a", set: { text: "bot" } }] }, { kind: "bot", id: "bot-1" })).toMatchObject({ ok: false, code: "whiteboard_busy" });
  });

  it("refuses the wrong method with 405", async () => {
    const id = await create();
    for (const [method, path] of [
      ["PUT", "/api/whiteboards"], ["GET", `/api/whiteboards/${id}/write`], ["POST", `/api/whiteboards/${id}/changes`], ["GET", `/api/whiteboards/${id}/restore`],
      ["POST", `/api/whiteboards/${id}/thumbnail`], ["PUT", `/api/whiteboards/${id}`], ["GET", "/api/whiteboards/writes/w/undo"],
    ] as const) expect((await call(method, path)).status, `${method} ${path}`).toBe(405);
  });
});
