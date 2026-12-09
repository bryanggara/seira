import { z } from "zod";

import { atLeast } from "../../shared/bot-access.ts";
import { renderBoardSvg } from "../../shared/whiteboard-render.ts";
import { WHITEBOARD_BRAND_KEYS, WHITEBOARD_ID_PATTERN, WHITEBOARD_LIMITS, type WhiteboardAuthor, type WhiteboardBrand, type WhiteboardSummary } from "../../shared/whiteboard.ts";
import type { VisibleSet } from "../bot-visibility.ts";
import type { WhiteboardHost } from "../host/whiteboard-host.ts";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteHandler } from "./table.ts";

const L = WHITEBOARD_LIMITS;
const WRITE_BODY_BYTES = 3_000_000;
const CACHE_BYTES = 24 * 1024 * 1024;
const IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_MIME = /^image\/(png|jpeg|gif|webp)$/;
const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; sandbox";

export interface WhiteboardRoutesDeps {
  host(): WhiteboardHost | null;
  visible(auth: RequestAuth): VisibleSet;
  /** The bots whose conversation this is: the bot of a chat, or every member of a room. Empty when the conversation is gone. */
  threadBots(threadId: string): readonly string[];
  /** Whether this person may put the attachment on a board of this conversation: a picture they uploaded, or one a message of the conversation already shows. */
  attachmentAllowed(auth: RequestAuth, threadId: string, name: string): boolean;
  /** Stores an uploaded picture and returns its attachment name. Throws when the bytes are not a picture. */
  saveImage?(bytes: Buffer, mime: string, uploadId: string | undefined): Promise<string>;
  /** The key that names this person in `by` fields. */
  person(auth: RequestAuth): string;
  /** Called after a person's Undo changed a board, so the chat card of that write can show the outcome. */
  undone?(info: { writeId: string; threadId: string; restored: number; skipped: number }): void;
}

const createBody = z.object({ threadId: z.string().min(1).max(200), title: z.string().max(L.title * 4).optional() });
const brandBody = z.strictObject({
  name: z.string().max(L.pageName).optional(),
  colors: z.strictObject(Object.fromEntries(WHITEBOARD_BRAND_KEYS.map((key) => [key, z.string().regex(/^#[0-9a-fA-F]{6}$/).optional()]))),
}).refine((brand) => Object.values(brand.colors).filter(Boolean).length <= 9);
const patchBody = z.strictObject({
  title: z.string().optional(),
  brand: brandBody.nullable().optional(),
  pages: z.array(z.strictObject({ id: z.string().regex(WHITEBOARD_ID_PATTERN).optional(), name: z.string(), at: z.number().optional() })).optional(),
});
const typingBody = z.object({ id: z.string().regex(WHITEBOARD_ID_PATTERN) });

const BOARD = "([\\w-]+)";
const BASE = "/api/whiteboards";
const ROUTE = new RegExp(`^${BASE}(?:/(?:(writes)/([\\w-]+)/undo|${BOARD}(?:/(restore|changes|write|typing|thumbnail|images|pages/([\\w.~:@+-]{1,40})/svg))?))?$`);

export function createWhiteboardRoutes(deps: WhiteboardRoutesDeps): RouteHandler {
  const cache = new Map<string, { seq: number; svg: string }>();
  let cached = 0;
  const remember = (key: string, seq: number, svg: string) => {
    const old = cache.get(key);
    if (old) cached -= old.svg.length;
    cache.delete(key);
    cache.set(key, { seq, svg });
    cached += svg.length;
    while (cached > CACHE_BYTES && cache.size > 1) {
      const first = cache.keys().next().value as string;
      cached -= cache.get(first)!.svg.length;
      cache.delete(first);
    }
  };

  return async ({ req, res, url, path, method, auth, json, readBody }) => {
    const match = ROUTE.exec(path);
    if (!match) return PASS;
    const host = deps.host();
    if (!host) return json(res, 503, { error: "Whiteboards are unavailable." });
    const visible = deps.visible(auth);
    const [, undoMark, writeId, boardId, action, svgPage] = match;
    const actor: WhiteboardAuthor = { kind: "person", id: deps.person(auth) };
    const notFound = () => json(res, 404, { error: "This whiteboard does not exist.", code: "whiteboard_not_found" });

    const seen = (summary: WhiteboardSummary | null): summary is WhiteboardSummary => summary !== null && visible.thread(summary.threadId);
    const writeRefusal = (threadId: string): { status: number; body: unknown } | null => {
      const bots = deps.threadBots(threadId);
      if (bots.length === 0) return { status: 404, body: { error: "This conversation does not exist.", code: "whiteboard_not_found" } };
      const levels = bots.map((botId) => visible.level(botId));
      if (levels.includes("none")) return { status: 404, body: { error: "This conversation does not exist.", code: "whiteboard_not_found" } };
      if (!levels.every((level) => atLeast(level, "chat"))) return { status: 403, body: { error: "You can look at this whiteboard, but you cannot change it.", code: "whiteboard_read_only" } };
      return null;
    };
    const allowWrite = (threadId: string): boolean => {
      const refused = writeRefusal(threadId);
      if (refused) json(res, refused.status, refused.body);
      return refused === null;
    };

    if (undoMark) {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const stored = host.store.write(writeId!);
      const summary = stored ? host.summary(stored.boardId) : null;
      if (!seen(summary)) return json(res, 404, { error: "This change is too old to undo.", code: "whiteboard_not_found" });
      if (!allowWrite(summary.threadId)) return;
      const outcome = host.undo(writeId!, actor);
      if (outcome.ok) {
        deps.undone?.({ writeId: writeId!, threadId: summary.threadId, restored: outcome.restored, skipped: outcome.skipped });
        return json(res, 200, { restored: outcome.restored, skipped: outcome.skipped, seq: outcome.seq });
      }
      return json(res, outcome.code === "whiteboard_not_found" ? 404 : 409, { error: outcome.message, code: outcome.code });
    }

    if (!boardId) {
      if (method === "GET") {
        const threadId = url.searchParams.get("threadId");
        if (!threadId) return json(res, 400, { error: "Say which conversation to list." });
        if (!visible.thread(threadId)) return json(res, 404, { error: "This conversation does not exist.", code: "whiteboard_not_found" });
        return json(res, 200, { whiteboards: host.list(threadId) });
      }
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const parsed = createBody.safeParse(await readBody(req));
      if (!parsed.success) return json(res, 400, { error: "Say which conversation the whiteboard belongs to." });
      const { threadId, title } = parsed.data;
      if (!visible.thread(threadId)) return json(res, 404, { error: "This conversation does not exist.", code: "whiteboard_not_found" });
      if (!allowWrite(threadId)) return;
      return json(res, 201, host.create({ threadId, ...(title ? { title } : {}), creator: actor }));
    }

    if (action === "restore") {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const summary = host.store.summary(boardId, true);
      if (!seen(summary)) return notFound();
      if (!allowWrite(summary.threadId)) return;
      if (summary.deletedAt === undefined) return json(res, 200, summary);
      const restored = host.restore(boardId);
      return restored ? json(res, 200, restored) : notFound();
    }

    const summary = host.summary(boardId);
    if (!seen(summary)) return notFound();

    if (!action) {
      if (method === "GET") {
        const page = url.searchParams.get("page") ?? undefined;
        const board = host.board(boardId, page);
        if (!board) return json(res, 404, { error: "This page does not exist.", code: "whiteboard_page_missing" });
        return json(res, 200, { ...board, claims: host.claims(boardId) });
      }
      if (method === "DELETE") {
        if (!allowWrite(summary.threadId)) return;
        return host.remove(boardId) ? json(res, 200, { ok: true }) : notFound();
      }
      if (method !== "PATCH") return json(res, 405, { error: "method not allowed" });
      if (!allowWrite(summary.threadId)) return;
      const parsed = patchBody.safeParse(await readBody(req));
      if (!parsed.success || (parsed.data.title === undefined && parsed.data.brand === undefined && parsed.data.pages === undefined)) {
        return json(res, 400, { error: "Send a title, a brand palette or a list of pages.", code: "whiteboard_shape" });
      }
      const title = parsed.data.title?.trim();
      if (title !== undefined && (!title || title.length > L.title)) return json(res, 400, { error: `Use a title of 1 to ${L.title} characters.`, code: "whiteboard_text_too_long" });
      let latest: WhiteboardSummary = summary;
      const results = [
        parsed.data.pages !== undefined ? host.setPages(boardId, parsed.data.pages) : null,
        parsed.data.brand !== undefined ? host.setBrand(boardId, parsed.data.brand as WhiteboardBrand | null) : null,
        title !== undefined ? host.rename(boardId, title) : null,
      ];
      for (const result of results) {
        if (result === null) continue;
        if ("ok" in result) return json(res, result.code === "whiteboard_not_found" ? 404 : 409, { error: result.message, code: result.code });
        latest = result;
      }
      return json(res, 200, latest);
    }

    if (action === "changes") {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      const since = Number(url.searchParams.get("since"));
      if (!Number.isSafeInteger(since) || since < 0) return json(res, 400, { error: "Say which change number to start after." });
      const changes = host.changes(boardId, since);
      if (!changes) return notFound();
      return json(res, 200, "resync" in changes ? { ...changes, code: "whiteboard_resync" } : changes);
    }

    if (action === "write") {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      if (!allowWrite(summary.threadId)) return;
      const outcome = host.write(boardId, await readBody(req, WRITE_BODY_BYTES), actor, { attachmentOk: (name) => deps.attachmentAllowed(auth, summary.threadId, name) });
      if (outcome.ok) return json(res, 200, outcome.result);
      if (outcome.code === "whiteboard_not_found") return notFound();
      return json(res, 409, { error: outcome.message, code: outcome.code, refused: outcome.refused });
    }

    if (action === "images") {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      if (!allowWrite(summary.threadId)) return;
      const mime = String(req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
      if (!deps.saveImage || !IMAGE_MIME.test(mime)) return json(res, 400, { error: "Use a PNG, JPEG, GIF or WebP picture.", code: "whiteboard_image_type" });
      const uploadId = url.searchParams.get("uploadId") ?? undefined;
      const declared = Number(req.headers["content-length"] ?? 0);
      if (declared > IMAGE_BYTES) {
        req.resume();
        return json(res, 413, { error: "This picture is larger than 10 MB.", code: "whiteboard_image_too_big" });
      }
      const chunks: Buffer[] = [];
      let received = 0;
      const bytes = await new Promise<Buffer | null>((resolve, reject) => {
        req.on("data", (chunk: Buffer) => {
          received += chunk.byteLength;
          if (received > IMAGE_BYTES) return resolve(null);
          chunks.push(chunk);
        });
        req.on("end", () => resolve(Buffer.concat(chunks)));
        req.on("error", reject);
      });
      if (bytes === null) return json(res, 413, { error: "This picture is larger than 10 MB.", code: "whiteboard_image_too_big" });
      let attachment: string;
      try {
        attachment = await deps.saveImage(bytes, mime, uploadId);
      } catch (error) {
        const status = (error as { status?: number }).status;
        if (status === 413 || status === 507) return json(res, status, { error: status === 413 ? "This picture is larger than 10 MB." : "There is no room left for pictures.", code: status === 413 ? "whiteboard_image_too_big" : "whiteboard_image_full" });
        return json(res, 400, { error: "This file is not a usable picture.", code: "whiteboard_image_type" });
      }
      host.store.allowAttachment(boardId, attachment);
      return json(res, 201, { attachment });
    }

    if (action === "typing") {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      if (!allowWrite(summary.threadId)) return;
      const parsed = typingBody.safeParse(await readBody(req));
      if (!parsed.success) return json(res, 400, { error: "Say which element you are typing in." });
      return host.typing(boardId, parsed.data.id) ? json(res, 200, { ok: true }) : json(res, 404, { error: "This element does not exist.", code: "whiteboard_unknown_element" });
    }

    if (method !== "GET") return json(res, 405, { error: "method not allowed" });
    const dark = url.searchParams.get("theme") === "dark";
    const thumbnail = action === "thumbnail";
    const page = thumbnail ? summary.pages[0]!.id : svgPage!;
    if (!summary.pages.some((one) => one.id === page)) return json(res, 404, { error: "This page does not exist.", code: "whiteboard_page_missing" });
    const key = `${boardId}|${page}|${dark ? "dark" : "light"}|${thumbnail ? "thumb" : "page"}`;
    const etag = `"${boardId}-${summary.seq}-${page}-${dark ? "d" : "l"}-${thumbnail ? "t" : "p"}"`;
    const headers = {
      "content-type": "image/svg+xml; charset=utf-8",
      "x-content-type-options": "nosniff",
      "content-security-policy": SVG_CSP,
      "cache-control": "private, no-cache",
      etag,
    };
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    let hit = cache.get(key);
    if (!hit || hit.seq !== summary.seq) {
      const svg = renderBoardSvg(host.store.pageElements(boardId, page), {
        theme: dark ? "dark" : "light",
        ...(thumbnail ? { maxElements: L.thumbnailElements } : {}),
        ...(summary.brand ? { brand: summary.brand } : {}),
        imageUrl: (attachment) => `/api/attachments/${attachment}`,
      });
      remember(key, summary.seq, svg);
      hit = { seq: summary.seq, svg };
    }
    res.writeHead(200, { ...headers, "content-length": String(Buffer.byteLength(hit.svg)) });
    res.end(hit.svg);
  };
}
