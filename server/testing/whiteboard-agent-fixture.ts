import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import type { WhiteboardCardData, WhiteboardFrame } from "../../shared/whiteboard.ts";
import type { InternalTriggerContext } from "../app-trigger-host.ts";
import { json, readBody } from "../harness/http.ts";
import { createWhiteboardHost, type WhiteboardHost } from "../host/whiteboard-host.ts";
import { createWhiteboardTurns, type WhiteboardTurns } from "../host/whiteboard-turns.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createWhiteboardAgentRoutes } from "../routes/whiteboard-agent.ts";
import { PASS } from "../routes/table.ts";

type Member = InternalTriggerContext["from"];
export const member = (id: string, extra: Record<string, unknown> = {}): Member => ({ id, name: id, color: "blue", ...extra }) as unknown as Member;

export interface PostedCard { threadId: string; from: string; card: WhiteboardCardData; text: string }

/** The bot route of the whiteboard on a real host and a real HTTP server, one bot turn per call. */
export function whiteboardAgentFixture(options: { threads?: Record<string, string[]>; guestThreads?: string[]; carried?: Record<string, string[]>; bots?: Member[]; now?: () => number } = {}) {
  const frames: WhiteboardFrame[] = [];
  const cards: PostedCard[] = [];
  const host: WhiteboardHost = createWhiteboardHost({ dataDir: ":memory:", emit: (frame) => frames.push(frame), ...(options.now ? { now: options.now } : {}) });
  const turns: WhiteboardTurns = createWhiteboardTurns((boardId, botId) => void host.clearClaim(boardId, botId));
  const bots = new Map((options.bots ?? []).map((bot) => [bot.id, bot]));
  const threads = options.threads ?? {};
  const routes = createWhiteboardAgentRoutes({
    host: () => host,
    turns: () => turns,
    threadBots: (threadId) => threads[threadId] ?? [],
    bot: (id) => bots.get(id),
    attachmentAllowed: (threadId, name) => options.carried?.[threadId]?.includes(name) ?? false,
    guestDriven: (threadId) => options.guestThreads?.includes(threadId) ?? false,
    postCard: ({ threadId, from, card, text }) => void cards.push({ threadId, from: from.id, card, text }),
  });
  let current: InternalTriggerContext = { from: member("scout"), threadId: "t1", ownsThread: (botId, threadId) => threads[threadId]?.includes(botId) ?? false, guestDriven: false, outsideDriven: () => false, canCommit: () => true };
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const out = await routes(current)({ req, res, url, path: url.pathname, method: req.method ?? "GET", auth: { kind: "loopback" } as unknown as RequestAuth, json, readBody });
    if (out === PASS) json(res, 404, { error: "no route" });
  });
  const ready = new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const call = async (body: Record<string, unknown>, context: Partial<InternalTriggerContext> = {}) => {
    await ready;
    current = { ...current, ...context };
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/internal/whiteboard`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const client = {
    apiResponse: async (_path: string, init: RequestInit) => {
      const sent = JSON.parse(String(init.body)) as Record<string, unknown>;
      const { fromBotId: _bot, fromThreadId: _thread, ...rest } = sent;
      const { status, body } = await call(rest);
      return { ok: status < 300, status, body };
    },
  };
  return {
    host, frames, cards, turns, call, client,
    context: { botId: "scout", threadId: "t1", externalRuntime: false, sharedComputers: false, client } as never,
    close: async () => { await new Promise((done) => server.close(done)); host.close(); },
  };
}
