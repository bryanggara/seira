// @devs end to end: a fixture server with the synthetic Claude CLI and a fake Seira team endpoint on loopback. A
// message that tags @devs makes exactly one bug report draft, with the bot's report_bug summary or, when the bot never
// calls it, with the server's own facts. Nothing reaches the team until the person selects "Send report" (the draft
// route); the draft shows the issue as it will be published, with secrets masked and the conversation itself left out.
// Then the loop closes: the server asks the team about its reports (every 1.5 s here), the person's message shows each
// one's status, and once the team says it is fixed in the version this server runs, one line says so, once.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

import { launchVerificationServer, type VerificationServer } from "../scripts/control-seira.ts";
import { hostTimeout } from "./testing/host-timeout.ts";

const KEY = `sk-ant-${"k".repeat(40)}`;
const TOKEN = `ghp_${"t".repeat(36)}`;
type Report = Record<string, string>;
type BugReport = { id: string; status: string; fixedIn?: string; running?: boolean };
type BugOffer = { id: string; for: string; from: string; by?: string; state: string; issue?: number };
type Row = { id: string; role: string; kind: string; text?: string; tool?: { name: string; ok?: boolean; output?: string }; bugReport?: BugReport; bugOffer?: BugOffer };
type Draft = { id: string; from: string; by?: string; state: string; title: string; description: string; diagnostics: string; direct: boolean };
/** What the fake team says about every report it is asked about, and every question it got. */
const team = { status: "received", fixedIn: null as string | null, notify: true };
const questions: Array<{ body: { installId: string; ids: string[] }; signed: boolean }> = [];
const VERSION = (JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")) as { version: string }).version;

let endpoint: Server;
const received: Report[] = [];
let fixture: VerificationServer;
let script = "";
let url = "";
let scout: { id: string; threadId: string };

const api = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(url + path, { method, headers: { "content-type": "application/json", origin: url }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, body: await response.json() as any };
};
const rows = async () => (await api("GET", `/api/threads/${scout.threadId}/messages?limit=200`)).body.messages as Row[];
const idle = async () => ((await api("GET", "/api/bots")).body.bots as Array<{ id: string; busy?: boolean; activity?: string }>)
  .filter((bot) => bot.id === scout.id).every((bot) => !bot.busy && bot.activity !== "working");
const plan = (calls: unknown[], reply: string) => {
  writeFileSync(join(script, "tool-calls.json"), JSON.stringify(calls));
  writeFileSync(join(script, "reply.txt"), reply);
};
async function until(done: () => Promise<boolean> | boolean, timeoutMs = 60_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!(await done())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
/** The draft line under the person's message that starts with `prefix`. */
const offerUnder = async (prefix: string) => (await rows()).find((row) => row.role === "user" && row.text?.startsWith(prefix))?.bugOffer;
const settleTime = () => new Promise((resolve) => setTimeout(resolve, 3_000));
async function say(text: string, reply: string) {
  const sent = await api("POST", `/api/bots/${scout.id}/messages`, { text, threadId: scout.threadId });
  expect(sent.status, JSON.stringify(sent.body)).toBe(202);
  await until(async () => await idle() && (await rows()).some((row) => row.role === "bot" && row.kind === "text" && row.text === reply));
}

beforeAll(async () => {
  endpoint = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (request.method === "POST" && request.url === "/api/bug-reports/status" && request.headers["content-type"] === "application/json") {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { installId: string; ids: string[] };
        questions.push({ body, signed: "x-omb-cloud-signature" in request.headers });
        const reports = body.ids.map((id) => ({ id, status: team.status, fixedIn: team.status === "fixed" ? team.fixedIn : null }));
        response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ reports, notify: team.notify }));
        return;
      }
      if (request.method !== "POST" || request.url !== "/api/bug-reports" || request.headers["content-type"] !== "application/json") {
        response.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "Not found." }));
        return;
      }
      received.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Report);
      response.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify({ id: `report-${received.length}` }));
    });
  });
  await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
  script = mkdtempSync(join(tmpdir(), "seira-devs-e2e-"));
  plan([], "Hello.");
  fixture = await launchVerificationServer({
    ...process.env,
    SEIRA_BUG_REPORT_URL: `http://127.0.0.1:${(endpoint.address() as AddressInfo).port}/api/bug-reports`,
    SEIRA_DEVS_STATUS_MS: "1500",
    FAKE_CLAUDE_TOOL_CALLS_FILE: join(script, "tool-calls.json"),
    FAKE_CLAUDE_REPLY_FILE: join(script, "reply.txt"),
  });
  url = fixture.info.url;
  expect((await api("PATCH", "/api/config", { profile: { name: "Ada", email: "Ada@Example.com" } })).status).toBe(200);
  const created = await api("POST", "/api/bots", { name: "Scout" });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  scout = { id: created.body.bot.id, threadId: created.body.bot.mainThreadId ?? created.body.bot.threadId };
}, hostTimeout(120_000));

afterAll(async () => {
  await fixture?.close();
  await new Promise((resolve) => endpoint?.close(resolve));
  if (script) rmSync(script, { recursive: true, force: true });
});

it("makes one draft with the bot's report_bug summary and the facts, redacted, sends nothing, and sends it when the person selects Send report", async () => {
  plan([
    { name: "Bash", input: { command: "convert in.png out.webp" }, ok: false, output: `convert: command not found (OPENAI_API_KEY=${KEY})` },
    { name: "report_bug", server: "agents", input: { went_wrong: "Pictures never load", you_saw: `Bash failed: convert: command not found; token ${TOKEN}`, steps: "1. Attach a picture\n2. Send it" } },
  ], "I prepared your report.");
  await say(`@devs pictures never load (my key is ${KEY})`, "I prepared your report.");
  await until(async () => (await offerUnder("@devs pictures never load")) !== undefined);
  await settleTime();
  expect(received).toHaveLength(0);

  const offer = (await offerUnder("@devs pictures never load"))!;
  expect(offer).toEqual({ id: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/), for: "user", from: "devs", by: "Scout", state: "offer" });
  const dump = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8")) as { prompt: unknown };
  expect(JSON.stringify(dump.prompt)).toContain("this message tags @devs, so it is a bug report for the Seira team");
  expect(JSON.stringify(dump.prompt)).toContain("@devs is this report, not a bot, a room or a contact: do not look for it, and never tell the person that @devs is not available.");
  const tool = (await rows()).find((row) => row.kind === "activity" && row.tool?.name === "report_bug");
  expect(tool?.tool?.output).toContain("Your bug report is ready. Review it under your message and select Send report. Nothing is sent before that.");

  // The person reads the draft before anything is sent.
  const read = await api("GET", `/api/bug-reports/drafts/${offer.id}`);
  expect(read.status).toBe(200);
  const draft = read.body as Draft;
  expect(draft).toMatchObject({ id: offer.id, from: "devs", by: "Scout", state: "offer", direct: true });
  expect(draft.title).not.toBe("");
  expect(draft.description.split("\n")[0]).toBe(`pictures never load (my key is «redacted ${KEY.length} chars»)`);
  expect(draft.description).toContain("Scout's summary: Pictures never load");
  expect(draft.diagnostics).toContain(`Conversation: ${scout.threadId}`);
  expect(draft.diagnostics).not.toMatch(/^\s*Install:/m);
  for (const secret of [KEY, TOKEN]) expect(JSON.stringify(draft)).not.toContain(secret);
  expect(received).toHaveLength(0);

  const sent = await api("POST", `/api/bug-reports/drafts/${offer.id}/send`, {});
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  expect(sent.body.state).toBe("sent");
  expect(received).toHaveLength(1);

  const [report] = received;
  expect(Object.keys(report!).sort()).toEqual(["appVersion", "description", "diagnostics", "installId", "platform", "source", "title"]);
  expect(report).toMatchObject({ source: "bot", title: "Pictures never load" });
  expect(report!.title).toBe(draft.title);
  expect(report!.installId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  expect(report!.appVersion).toMatch(/^\d+\.\d+\.\d+/);
  expect(report!.platform).toMatch(/^(darwin|linux|win32) \w+, self-hosted server$/);
  expect(report!.description).toBe(draft.description);
  expect(report!.description).toContain("Steps to reproduce: 1. Attach a picture\n2. Send it");
  expect(report!.diagnostics).toContain(`Conversation: ${scout.threadId}`);
  expect(report!.diagnostics).toContain("Bot: Scout");
  expect(report!.diagnostics).toMatch(/Engine: Verification fixture \(claude\), model /);
  expect(report!.diagnostics).toContain("tool Bash failed: convert: command not found");
  expect(report!.diagnostics).toContain("Summary from a bot: yes, by Scout (report_bug)");
  const whole = JSON.stringify(report);
  for (const secret of [KEY, TOKEN]) expect(whole).not.toContain(secret);
  expect(whole).not.toContain("ada@example.com");
  expect(whole).not.toContain("I prepared your report.");
  expect(whole).not.toContain("convert in.png out.webp");

  await until(async () => (await offerUnder("@devs pictures never load"))?.state === "sent", 20_000);
  expect((await rows()).filter((row) => row.kind === "activity" && row.tool?.name.startsWith("notice:"))).toEqual([]);
}, hostTimeout(120_000));

it("still makes the draft, with the server's facts, when the bot never calls report_bug, and only once", async () => {
  plan([], "Sorry, I am not sure what happened.");
  await say("@devs the send button froze again", "Sorry, I am not sure what happened.");
  await until(async () => (await offerUnder("@devs the send button froze again")) !== undefined, 30_000);
  await settleTime();
  expect(received).toHaveLength(1);
  const offer = (await offerUnder("@devs the send button froze again"))!;
  expect(offer).toEqual({ id: expect.any(String), for: "user", from: "devs", state: "offer" });
  const draft = (await api("GET", `/api/bug-reports/drafts/${offer.id}`)).body as Draft;
  expect(draft.description.split("\n")[0]).toBe("the send button froze again");
  expect(draft.description).toContain("No summary from a bot: the bot did not call report_bug.");
  expect(draft.diagnostics).toContain("tool Bash failed: convert: command not found");
  expect(draft.diagnostics).not.toContain("notice:");
  expect(received).toHaveLength(1);

  expect((await api("POST", `/api/bug-reports/drafts/${offer.id}/send`, {})).status).toBe(200);
  expect(received).toHaveLength(2);
  expect(received[1]!.description.split("\n")[0]).toBe("the send button froze again");
  expect(received[1]!.title).toBe(draft.title);
  expect(received[1]!.description).toContain("No summary from a bot: the bot did not call report_bug.");
  await until(async () => (await offerUnder("@devs the send button froze again"))?.state === "sent", 20_000);

  plan([], "Noted.");
  await say("a message without the tag, and `@devs` in code", "Noted.");
  await settleTime();
  expect(received).toHaveLength(2);
  expect((await rows()).filter((row) => row.bugOffer)).toHaveLength(2);
}, hostTimeout(120_000));

it("shows each report's status on the message that sent it, and once the team fixes it in the version this server runs, says so once", async () => {
  const asked = (await rows()).filter((row) => row.role === "user" && row.text?.startsWith("@devs"));
  expect(asked).toHaveLength(2);
  await until(async () => (await rows()).filter((row) => row.bugReport?.status === "received").length === 2, 20_000);
  expect((await rows()).filter((row) => row.bugReport).map((row) => row.bugReport)).toEqual([{ id: "report-1", status: "received" }, { id: "report-2", status: "received" }]);
  // The server's own install asks about its own open reports, unsigned (this is not a Cloud home).
  await until(() => questions.some((question) => question.body.ids.length === 2), 20_000);
  expect(questions.at(-1)!.body.ids.sort()).toEqual(["report-1", "report-2"]);
  expect(questions.at(-1)!.body.installId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  expect(questions.every((question) => !question.signed)).toBe(true);
  // The team marks both fixed in this very version.
  Object.assign(team, { status: "fixed", fixedIn: VERSION });
  const line = `notice: Fixed in ${VERSION}. Want to try again?`;
  await until(async () => (await rows()).filter((row) => row.kind === "activity" && row.tool?.name === line).length === 2, 20_000);
  expect((await rows()).filter((row) => row.role === "user" && row.bugReport).map((row) => row.bugReport))
    .toEqual([{ id: "report-1", status: "fixed", fixedIn: VERSION, running: true }, { id: "report-2", status: "fixed", fixedIn: VERSION, running: true }]);
  expect((await rows()).find((row) => row.tool?.name === line)!.bugReport).toEqual({ id: expect.stringMatching(/^report-[12]$/), status: "fixed", fixedIn: VERSION, running: true });
  // One notification for each, about Scout's chat.
  const notifications = (await api("GET", "/api/notifications")).body.notifications as Array<{ kind: string; botName: string; threadId: string; body: string }>;
  expect(notifications.filter((entry) => entry.body === `Fixed in ${VERSION}. Want to try again?`).map(({ kind, botName, threadId }) => ({ kind, botName, threadId })))
    .toEqual([{ kind: "notice", botName: "Scout", threadId: scout.threadId }, { kind: "notice", botName: "Scout", threadId: scout.threadId }]);
  // Never again: several more rounds pass, and no more questions are asked about reports told.
  const after = questions.length;
  await new Promise((resolve) => setTimeout(resolve, 5_000));
  expect((await rows()).filter((row) => row.tool?.name === line)).toHaveLength(2);
  expect(questions.length).toBe(after);
}, hostTimeout(120_000));

it("makes one draft with the bot's report_bug summary for a plain ask without @devs, and sends it only when the person selects Send report", async () => {
  const asked = "Please report this to the Seira team: the password card never showed up";
  const before = received.length;
  plan([{ name: "report_bug", server: "agents", input: { went_wrong: "The password card never showed up", steps: "1. Ask for a password\n2. Wait for the card" } }], "I prepared your report.");
  await say(asked, "I prepared your report.");
  await until(async () => (await offerUnder(asked)) !== undefined);
  await settleTime();
  expect(received).toHaveLength(before);

  const offer = (await offerUnder(asked))!;
  expect(offer).toEqual({ id: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/), for: "user", from: "devs", by: "Scout", state: "offer" });
  const dump = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8")) as { prompt: unknown };
  expect(JSON.stringify(dump.prompt)).not.toContain("this message tags @devs");
  const tool = (await rows()).findLast((row) => row.kind === "activity" && row.tool?.name === "report_bug");
  expect(tool?.tool?.ok).not.toBe(false);
  expect(tool?.tool?.output).toContain("Your bug report is ready. Review it under your message and select Send report. Nothing is sent before that.");

  const draft = (await api("GET", `/api/bug-reports/drafts/${offer.id}`)).body as Draft;
  expect(draft).toMatchObject({ id: offer.id, from: "devs", by: "Scout", state: "offer", direct: true });
  expect(draft.description.split("\n")[0]).toBe(asked);
  expect(draft.description).toContain("Scout's summary: The password card never showed up");
  expect(received).toHaveLength(before);

  const sent = await api("POST", `/api/bug-reports/drafts/${offer.id}/send`, {});
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  expect(sent.body.state).toBe("sent");
  expect(received).toHaveLength(before + 1);
  expect(received.at(-1)!.description).toBe(draft.description);
  await until(async () => (await offerUnder(asked))?.state === "sent", 20_000);
}, hostTimeout(120_000));
