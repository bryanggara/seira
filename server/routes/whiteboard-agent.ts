import { z } from "zod";

import { outlineBoard } from "../../shared/whiteboard-outline.ts";
import {
  WHITEBOARD_ID_PATTERN,
  WHITEBOARD_LIMITS,
  type WhiteboardBox,
  type WhiteboardCardData,
  type WhiteboardSummary,
  type WhiteboardWriteResult,
} from "../../shared/whiteboard.ts";
import type { InternalTriggerContext } from "../app-trigger-host.ts";
import type { WhiteboardHost } from "../host/whiteboard-host.ts";
import type { WhiteboardTurns } from "../host/whiteboard-turns.ts";
import { canManage } from "../peer-roster.ts";
import { PASS, type RouteContext, type RouteHandler } from "./table.ts";

const L = WHITEBOARD_LIMITS;
const ROUTE = "/api/internal/whiteboard";
const GUEST_REFUSAL = "Only the Cloud's owner can change whiteboards. Tell the person to ask from their own conversation.";
const NOT_YOURS = "This whiteboard belongs to a conversation you do not work in, and you may not manage a bot in it.";
const NOT_FOUND = "This whiteboard does not exist. Call whiteboard action=list to see the boards of this conversation.";
const BODY_BYTES = 3_000_000;

export interface WhiteboardAgentDeps {
  host(): WhiteboardHost | null;
  turns(): WhiteboardTurns | null;
  /** The bots whose conversation this is: the bot of a chat, or every member of a room. */
  threadBots(threadId: string): readonly string[];
  bot(id: string): InternalTriggerContext["from"] | null | undefined;
  /** Whether a guest drives the turns of this conversation. */
  guestDriven(threadId: string): boolean;
  /** Whether a picture of the attachment store may go on a board of this conversation. */
  attachmentAllowed(threadId: string, name: string): boolean;
  /** Adds the chat message that shows one write of a bot. */
  postCard(input: { threadId: string; from: InternalTriggerContext["from"]; card: WhiteboardCardData; text: string }): void;
}

const id = z.string().regex(WHITEBOARD_ID_PATTERN);
const box = z.strictObject({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });
const body = z.object({
  action: z.enum(["list", "create", "claim", "read", "write"]),
  boardId: id.optional(),
  title: z.string().max(L.title * 4).optional(),
  page: id.optional(),
  area: box.optional(),
  ids: z.array(id).max(L.readIds).optional(),
  frame: id.optional(),
  cursor: z.string().max(12).optional(),
  ops: z.array(z.unknown()).optional(),
  layout: z.unknown().optional(),
}).passthrough();

const cardText = (result: WhiteboardWriteResult): string => {
  const parts = [
    result.added.length ? `${result.added.length} added` : "",
    result.changed.length ? `${result.changed.length} changed` : "",
    result.removed.length ? `${result.removed.length} removed` : "",
  ].filter(Boolean);
  return `Whiteboard updated: ${parts.join(", ") || "no changes"}.`;
};

const writeLine = (result: WhiteboardWriteResult): string => {
  const parts = [`added ${result.added.length}`, `changed ${result.changed.length}`, `removed ${result.removed.length}`];
  const flaws = result.issues.length + result.moreIssues;
  return `Wrote to the board (${parts.join(", ")}); it is now at change ${result.seq}.${flaws ? ` ${flaws} layout problem${flaws === 1 ? "" : "s"} found.` : ""}`;
};

function claimArea(ops: readonly unknown[]): { area?: WhiteboardBox; ids?: string[] } {
  const ids = new Set<string>();
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const op of ops) {
    if (typeof op !== "object" || op === null) continue;
    const item = op as { op?: unknown; id?: unknown; element?: Record<string, unknown> };
    if ((item.op === "update" || item.op === "delete") && typeof item.id === "string" && ids.size < L.readIds) ids.add(item.id);
    const el = item.element;
    if (item.op !== "add" || !el || typeof el.x !== "number" || typeof el.y !== "number") continue;
    const w = typeof el.w === "number" ? el.w : 160;
    const h = typeof el.h === "number" ? el.h : 120;
    x0 = Math.min(x0, el.x);
    y0 = Math.min(y0, el.y);
    x1 = Math.max(x1, el.x + w);
    y1 = Math.max(y1, el.y + h);
  }
  const area = Number.isFinite(x0) && x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : undefined;
  return { ...(area ? { area } : {}), ...(ids.size ? { ids: [...ids] } : {}) };
}

export function createWhiteboardAgentRoutes(deps: WhiteboardAgentDeps): (context: InternalTriggerContext) => RouteHandler {
  return (context) => async ({ req, res, path, method, json, readBody }: RouteContext) => {
    if (path !== ROUTE || method !== "POST") return PASS;
    const host = deps.host();
    if (!host) return json(res, 503, { error: "Whiteboards are unavailable." });
    if (!context.ownsThread(context.from.id, context.threadId)) return json(res, 403, { error: "source conversation does not belong to sender" });
    if (context.guestDriven) return json(res, 403, { error: GUEST_REFUSAL, code: "whiteboard_read_only" });
    const parsed = body.safeParse(await readBody(req, BODY_BYTES));
    if (!parsed.success) return json(res, 400, { error: "Send an action (list, create, claim, read or write) and valid ids.", code: "whiteboard_shape" });
    const input = parsed.data;
    const bot = context.from;
    const actor = { kind: "bot", id: bot.id } as const;

    const mayUse = (threadId: string): boolean => {
      if (context.ownsThread(bot.id, threadId)) return true;
      const members = deps.threadBots(threadId);
      return members.length > 0 && members.every((one) => {
        const target = deps.bot(one);
        return Boolean(target) && canManage(bot, target!);
      });
    };
    const brief = (summary: WhiteboardSummary) => ({
      id: summary.id, title: summary.title, seq: summary.seq, elements: summary.elementCount, pages: summary.pages.map((page) => ({ id: page.id, name: page.name })),
    });
    const board = (): WhiteboardSummary | null => {
      if (!input.boardId) {
        json(res, 400, { error: "Say which board with board_id. Call whiteboard action=list to see them.", code: "whiteboard_shape" });
        return null;
      }
      const summary = host.summary(input.boardId);
      if (!summary) {
        json(res, 404, { error: NOT_FOUND, code: "whiteboard_not_found" });
        return null;
      }
      if (!mayUse(summary.threadId)) {
        json(res, 403, { error: NOT_YOURS, code: "whiteboard_not_yours" });
        return null;
      }
      return summary;
    };

    if (input.action === "list") return json(res, 200, { whiteboards: host.list(context.threadId).map(brief) });

    if (input.action !== "read" && !context.canCommit()) return json(res, 401, { error: "The requesting turn ended before this change could be saved" });

    if (input.action === "create") {
      const created = host.create({ threadId: context.threadId, ...(input.title ? { title: input.title } : {}), creator: actor });
      return json(res, 201, { whiteboard: brief(created) });
    }

    const summary = board();
    if (!summary) return;

    if (input.action === "read") {
      const page = input.page ?? summary.pages[0]!.id;
      const found = host.board(summary.id, page);
      if (!found) return json(res, 404, { error: "This page does not exist.", code: "whiteboard_page_missing" });
      if (input.ids?.length) return json(res, 200, { whiteboard: brief(found), page, elements: found.elements.filter((el) => input.ids!.includes(el.id)).slice(0, L.readIds) });
      const outline = outlineBoard(found, found.elements, { pageId: page, ...(input.cursor ? { cursor: input.cursor } : {}), ...(input.frame ? { frame: input.frame } : {}) });
      return json(res, 200, { whiteboard: brief(found), page, claims: host.claims(summary.id).map((claim) => claim.botId), text: outline.text, ...(outline.cursor ? { cursor: outline.cursor } : {}) });
    }

    const claimOn = (area: { area?: WhiteboardBox; ids?: string[] }) => {
      const claimed = host.claim(summary.id, bot.id, { ...(input.page ? { page: input.page } : {}), ...area });
      if (!("ok" in claimed)) deps.turns()?.noteClaim(bot.id, context.threadId, summary.id);
      return claimed;
    };

    if ((input.action === "claim" || input.action === "write") && summary.threadId !== context.threadId && deps.guestDriven(summary.threadId)) {
      return json(res, 403, { error: GUEST_REFUSAL, code: "whiteboard_read_only" });
    }

    if (input.action === "claim") {
      const claimed = claimOn({ ...(input.area ? { area: input.area } : {}), ...(input.ids ? { ids: input.ids } : {}) });
      if ("ok" in claimed) return json(res, claimed.code === "whiteboard_not_found" ? 404 : 400, { error: claimed.message, code: claimed.code });
      return json(res, 200, { claimed: true, expiresInSeconds: Math.round(L.claimTtlMs / 1000), page: claimed.page });
    }

    if (!input.ops?.length) return json(res, 400, { error: "Send ops: a list of add, update or delete steps.", code: "whiteboard_shape" });
    const ops = input.page
      ? input.ops.map((op) => {
        const item = op as { op?: unknown; element?: Record<string, unknown> };
        return item && typeof item === "object" && item.op === "add" && item.element && typeof item.element === "object" && item.element.page === undefined
          ? { ...item, element: { ...item.element, page: input.page } }
          : op;
      })
      : input.ops;
    if (!host.claims(summary.id).some((claim) => claim.botId === bot.id)) {
      const area = claimArea(ops);
      if ("ok" in claimOn(area)) claimOn({});
    }
    const outcome = host.write(summary.id, { ops, ...(input.layout !== undefined ? { layout: input.layout } : {}) }, actor, { attachmentOk: (name) => deps.attachmentAllowed(summary.threadId, name) });
    if (!outcome.ok) {
      if (outcome.code === "whiteboard_not_found") return json(res, 404, { error: NOT_FOUND, code: outcome.code });
      return json(res, 409, { error: outcome.message, code: outcome.code, refused: outcome.refused });
    }
    const { result } = outcome;
    const touched = result.added[0] ?? result.changed[0];
    const page = (touched ? host.store.state(summary.id)?.elements.get(touched)?.page : undefined) ?? input.page ?? summary.pages[0]!.id;
    if (result.added.length + result.changed.length + result.removed.length > 0) {
      deps.postCard({
        threadId: summary.threadId,
        from: bot,
        text: cardText(result),
        card: {
          boardId: summary.id, title: host.summary(summary.id)?.title ?? summary.title, page, seq: result.seq, writeId: result.writeId,
          added: result.added.length, changed: result.changed.length, removed: result.removed.length,
        },
      });
    }
    return json(res, 200, { seq: result.seq, revs: result.revs, removed: result.removed, issues: result.issues, moreIssues: result.moreIssues, text: writeLine(result) });
  };
}
