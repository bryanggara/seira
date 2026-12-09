import { WHITEBOARD_LIMITS } from "../../shared/whiteboard.ts";
import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";
import type { Json } from "./agents-client.ts";

export const WHITEBOARD_TOOL_NAMES: ReadonlySet<string> = new Set(["whiteboard"]);
export const WHITEBOARD_ROUTE = "/api/internal/whiteboard";
export const WHITEBOARD_DESCRIPTION_LIMIT = 2_500;

const L = WHITEBOARD_LIMITS;

export const WHITEBOARD_TOOL_DEFINITION = {
  name: "whiteboard",
  description:
    "The shared whiteboard of this chat, where you and the person draw. list: boards here. create: a new board. claim: say where you will work, before you think. read: an outline, one line per element; ids gives full elements. write: ops in one batch, all or nothing. "
    + `Batch every change into ONE write, up to ${L.opsPerWrite} ops. ops: {op:"add",element:{type,...}} (sticky, shape, text, arrow, stroke, frame, image, table), {op:"update",id,set:{...}} (null removes a field), {op:"delete",id}. `
    + "Give an arrow from and to as an element id, not x and y. Place with near:{id,side,gap} or layout:{kind:row|column|grid,gap} instead of x and y. "
    + "Put an open question on the board as an empty text with a hint. A person's locked element or text they are typing in is refused: leave it. "
    + "Read first before you change a board that a person changed. The result lists layout problems: fix them.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      action: { type: "string", enum: ["list", "create", "claim", "read", "write"] },
      board_id: { type: "string", description: "claim, read, write: from list or create." },
      title: { type: "string", maxLength: 480, description: "create: shown on the card." },
      page: { type: "string", description: "Page id. Default: the first page." },
      area: { type: "object", additionalProperties: false, properties: { x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" } }, required: ["x", "y", "w", "h"], description: "claim: the area you work in." },
      ids: { type: "array", maxItems: L.readIds, items: { type: "string" }, description: `claim: elements you work on. read: full elements of these ids, up to ${L.readIds}.` },
      frame: { type: "string", description: "read: only what lies in this frame." },
      cursor: { type: "string", description: "read: from the last result, for the next part." },
      ops: { type: "array", maxItems: L.opsPerWrite, items: { type: "object", additionalProperties: true }, description: "write: the changes." },
      layout: { type: "object", additionalProperties: true, description: "write: place the added elements that have no x and y." },
    },
    required: ["action"],
  },
};

const ACTIONS: ReadonlySet<string> = new Set(["list", "create", "claim", "read", "write"]);

function problemText(body: Json): string {
  const refused = Array.isArray(body.refused) ? (body.refused as Array<{ index?: unknown; id?: unknown; code?: unknown; message?: unknown }>) : [];
  const lines = refused.slice(0, 10).map((one) => `- op ${String(one.index)}${one.id ? ` (${String(one.id)})` : ""}: ${String(one.code)}: ${String(one.message)}`);
  const more = refused.length > 10 ? `\n- and ${refused.length - 10} more` : "";
  const code = typeof body.code === "string" ? ` [${body.code}]` : "";
  const hint = body.code === "whiteboard_locked" || body.code === "whiteboard_busy"
    ? "\nNothing was changed. Leave that element alone, or write again without it."
    : body.code === "whiteboard_changed" ? "\nNothing was changed. Read the board again, then write again." : "\nNothing was changed.";
  return `${String(body.error ?? "The whiteboard call was refused.")}${code}${lines.length ? `\n${lines.join("\n")}${more}` : ""}${hint}`;
}

function describe(action: string, body: Json): string {
  if (action === "list") {
    const boards = (body.whiteboards as Array<{ id: string; title: string; seq: number; elements: number; pages: Array<{ id: string; name: string }> }>) ?? [];
    if (!boards.length) return "No whiteboards in this conversation. Call whiteboard action=create.";
    return boards.map((one) => `${one.id} ${JSON.stringify(one.title)} change ${one.seq}, ${one.elements} elements, pages: ${one.pages.map((page) => `${page.id}=${JSON.stringify(page.name)}`).join(", ")}`).join("\n");
  }
  if (action === "create") {
    const board = body.whiteboard as { id: string; pages: Array<{ id: string }> };
    return `Created the whiteboard ${board.id} (page ${board.pages[0]?.id}). It is empty. Call whiteboard action=write with board_id ${board.id}.`;
  }
  if (action === "claim") return `Claimed on page ${String(body.page)}. It lasts ${String(body.expiresInSeconds)} seconds and ends with your turn; a write renews it.`;
  if (action === "read") {
    if (Array.isArray(body.elements)) return JSON.stringify({ page: body.page, elements: body.elements });
    const claims = Array.isArray(body.claims) && body.claims.length ? `\nOther bots working here: ${(body.claims as string[]).join(", ")}.` : "";
    return `${String(body.text)}${body.cursor ? `\nMore: call read again with cursor=${String(body.cursor)}.` : ""}${claims}`;
  }
  const issues = (body.issues as Array<{ kind: string; ids: string[]; message: string }>) ?? [];
  const more = Number(body.moreIssues ?? 0);
  const problems = issues.length ? `\nLayout problems, worst first:\n${issues.map((one) => `- ${one.kind} ${one.ids.join(",")}: ${one.message}`).join("\n")}${more ? `\n- and ${more} more` : ""}\nFix them in one more write.` : "";
  return `${String(body.text)}\nRevs: ${JSON.stringify(body.revs)}${problems}`;
}

export async function callWhiteboardTool(args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const action = typeof args.action === "string" ? args.action : "";
  if (!ACTIONS.has(action)) return { text: "whiteboard action is list, create, claim, read or write.", isError: true };
  const { board_id: boardId, ...rest } = args;
  const { ok, status, body } = await context.client.apiResponse("/api/internal/whiteboard", {
    method: "POST",
    body: JSON.stringify({ fromBotId: context.botId, fromThreadId: context.threadId, ...rest, ...(boardId !== undefined ? { boardId } : {}) }),
  });
  if (!ok) return { text: problemText(body.error === undefined && status ? { ...body, error: `HTTP ${status}` } : body), isError: true };
  return { text: describe(action, body) };
}
