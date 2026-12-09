// A real server and the real injected agents proxy; only the provider's planning is scripted (room-handoff-agent).
import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

import { launchVerificationServer, verificationServerArgs, verificationServerEnvironment, type VerificationServer } from "../scripts/control-seira.ts";
import { waitForExit } from "./testing/cleanup.ts";
import { readJsonLines } from "./testing/json-lines.ts";
import { readRegistry, writeRegistry } from "./testing/registry.ts";
import { openSse, type SseRecorder } from "./testing/sse.ts";

let fixture: VerificationServer;
let child: ChildProcess | undefined;
let events: SseRecorder;
let url: string;
let dataDir: string;
let planPath: string;
let bot: { id: string; threadId: string };
const plans: Record<string, { script: unknown[] }> = {};

const api = async (method: string, path: string, body?: unknown, status = 200) => {
  const response = await fetch(url + path, {
    method, headers: { "content-type": "application/json", origin: url },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15_000),
  });
  const result = await response.json() as any;
  expect(response.status, `${method} ${path}: ${JSON.stringify(result).slice(0, 400)}`).toBe(status);
  return result;
};
const messages = async () => (await api("GET", `/api/threads/${bot.threadId}/messages?limit=200`)).messages as any[];
const cards = async () => (await messages()).filter((message) => message.whiteboardCard);
const providerTurns = (): any[] => readJsonLines(`${planPath}.evidence.jsonl`);
const idle = () => expect.poll(async () => (await api("GET", "/api/bots")).bots.every((one: any) => !one.busy), { timeout: 20_000 }).toBe(true);
const step = (args: Record<string, unknown>) => ({ tool: "whiteboard", arguments: args, expectError: false });
const results = (turn: any) => turn.evidence.filter((entry: any) => entry.step).map((entry: any) => ({
  isError: Boolean(entry.response.error || entry.response.result?.isError),
  text: (entry.response.result?.content ?? []).map((part: any) => part.text).join("\n") || JSON.stringify(entry.response.error ?? null),
}));

const run = async (key: string, steps: unknown[], extra: Record<string, unknown> = {}) => {
  plans[bot.id]!.script.push({ key, match: [key], steps, reply: `Done: ${key}`, timeoutMs: 20_000 });
  writeFileSync(planPath, JSON.stringify(plans));
  await api("POST", `/api/bots/${bot.id}/messages`, { threadId: bot.threadId, text: `${key}: work on the whiteboard.`, ...extra }, 202);
  let turn: any;
  try {
    await expect.poll(() => (turn = providerTurns().find((candidate) => candidate.planKey === key)) !== undefined, { timeout: 30_000 }).toBe(true);
  } catch (error) {
    const rows = (await messages()).map((message) => `${message.role}/${message.kind}: ${String(message.text ?? JSON.stringify(message.card ?? message.tool ?? "")).slice(0, 200)}`);
    throw new Error(`${(error as Error).message}\nturns: ${JSON.stringify(providerTurns()).slice(0, 1500)}\nmessages: ${rows.join(" | ")}`);
  }
  await idle();
  return turn;
};
const sticky = (id: string, x: number) => ({ op: "add", element: { id, type: "sticky", x, y: 0, w: 120, h: 80, text: id, color: "yellow" } });
const newBoard = async (title: string) => (await api("POST", "/api/whiteboards", { threadId: bot.threadId, title }, 201)).id as string;
const frame = async (label: string, pred: (frame: any) => boolean, timeoutMs: number) => {
  try {
    return await events.until(pred, timeoutMs);
  } catch (error) {
    const seen = events.frames
      .filter((one: any) => String(one?.kind).startsWith("whiteboard") || one?.kind === "message.patch")
      .map((one: any) => JSON.stringify({ kind: one.kind, boardId: one.boardId, boardSeq: one.boardSeq, claim: one.claim, card: one.message?.whiteboardCard }).slice(0, 300));
    throw new Error(`${label}: ${(error as Error).message}\n${seen.join("\n")}`);
  }
};

beforeAll(async () => {
  fixture = await launchVerificationServer({}, undefined, undefined, undefined, undefined, { scripted: true });
  ({ url, dataDir } = fixture.info);
  planPath = join(dataDir, "room-plan.json");
  const created = (await api("POST", "/api/bots", { name: "Drawer" }, 201)).bot;
  bot = { id: created.id, threadId: created.threadId };
  plans[bot.id] = { script: [] };
  writeFileSync(planPath, JSON.stringify(plans));

  await waitForExit(fixture.child, { signal: "SIGTERM" });
  const saved = readRegistry(dataDir).bots;
  const drawer = saved.find((one: any) => one.id === bot.id);
  drawer.approvalMode = "full"; drawer.autoApprove = false;
  for (const task of drawer.tasks) { task.approvalMode = "full"; task.autoApprove = false; }
  writeRegistry(dataDir, { bots: saved });
  const env = verificationServerEnvironment({}, dataDir, Number(new URL(url).port));
  const log = openSync(fixture.info.logPath, "a", 0o600);
  child = spawn(process.execPath, verificationServerArgs(env), { cwd: join(import.meta.dirname, ".."), env, stdio: ["ignore", log, log] });
  closeSync(log);
  for (const deadline = Date.now() + 20_000; ;) {
    if (child.exitCode !== null) throw new Error(`restarted server exited; see ${fixture.info.logPath}`);
    try { if ((await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1000) })).ok) break; } catch {}
    if (Date.now() > deadline) throw new Error(`restarted server did not start; see ${fixture.info.logPath}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  events = await openSse(`${url}/api/events`, { origin: url });
}, 90_000);

afterAll(async () => {
  events?.close();
  await waitForExit(child, { signal: "SIGTERM" });
  await fixture?.close();
});

it("a bot write makes a card message and a changed frame, claims show at claim time and end with the turn, and Undo restores and marks the card", async () => {
  const boardId = await newBoard("Plan");
  const turn = await run("WRITE-1", [
    step({ action: "list" }),
    step({ action: "claim", board_id: boardId, area: { x: 0, y: 0, w: 400, h: 200 } }),
    step({ action: "write", board_id: boardId, ops: [sticky("a", 0), sticky("b", 200)] }),
    step({ action: "read", board_id: boardId }),
  ]);
  const [listed, claimed, written, read] = results(turn);
  expect([listed, claimed, written, read].map((one) => one.isError)).toEqual([false, false, false, false]);
  expect(listed.text).toContain(boardId);
  expect(claimed.text).toContain("Claimed on page p1.");
  expect(written.text).toContain("Wrote to the board (added 2, changed 0, removed 0)");
  expect(read.text).toMatch(/a sticky @0,0 120x80 yellow "a"/);

  const claim = await frame("claim", (one) => one.kind === "whiteboard.claim" && one.boardId === boardId && one.claim !== null, 5_000);
  expect(claim).toMatchObject({ botId: bot.id, claim: { page: "p1", area: { x: 0, y: 0, w: 400, h: 200 } } });
  const changed = await frame("changed", (one) => one.kind === "whiteboard.changed" && one.boardId === boardId && one.boardSeq === 1, 5_000);
  expect(changed.elements.map((el: any) => el.id).sort()).toEqual(["a", "b"]);
  await frame("claim end", (one) => one.kind === "whiteboard.claim" && one.boardId === boardId && one.claim === null, 10_000);

  const [card] = await cards();
  expect(card).toMatchObject({ role: "bot", text: "Whiteboard updated: 2 added.", whiteboardCard: { boardId, title: "Plan", page: "p1", seq: 1, added: 2, changed: 0, removed: 0 } });
  const { writeId } = card.whiteboardCard;

  const undone = await api("POST", `/api/whiteboards/writes/${writeId}/undo`);
  expect(undone).toMatchObject({ restored: 2, skipped: 0 });
  expect((await api("GET", `/api/whiteboards/${boardId}`)).elements).toEqual([]);
  await expect.poll(async () => (await cards())[0].whiteboardCard.undone).toEqual({ restored: 2, skipped: 0 });
  await frame("undo patch", (one) => one.kind === "message.patch" && one.message?.whiteboardCard?.undone?.restored === 2, 5_000);
}, 90_000);

it("a message sent with a whiteboard open gives the turn the board, the page, the change number and the selected elements", async () => {
  const boardId = await newBoard("Roadmap");
  const written = await api("POST", `/api/whiteboards/${boardId}/write`, { ops: [sticky("n1", 0), sticky("n2", 200)] });
  const turn = await run("OPEN-1", [], { openPage: { whiteboard: { boardId, page: "p1", seq: written.seq, selected: ["n2", "n1", "gone"] } } });
  const prompt = `${turn.system}\n${JSON.stringify(turn.prompt)}`;
  expect(prompt).toContain(`Board id \\"${boardId}\\", page id \\"p1\\", change number ${written.seq}.`);
  expect(prompt).toContain("Selected elements, newest last: n2, n1.");
  expect(prompt).toMatch(/n1 sticky @0,0 120x80 yellow \\"n1\\"/);
  const sent = (await messages()).find((message) => message.role === "user" && message.text?.startsWith("OPEN-1"));
  expect(sent.whiteboardView).toEqual({ boardId, page: "p1", seq: written.seq, selected: ["n2", "n1", "gone"] });
  await api("POST", `/api/bots/${bot.id}/messages`, { threadId: bot.threadId, text: "x", openPage: { whiteboard: { boardId, page: "p1", seq: -1 } } }, 400);
}, 90_000);
