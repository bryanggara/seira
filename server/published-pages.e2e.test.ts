// End-to-end: a bot on a real server and a real agents proxy publishes a page from its working folder, republishes it
// to the same link, and the person unpublishes it from the card. The desktop's pages access arrives on the private
// parent port; one loopback stub stands in for the Admin's token route and the pages Worker. No external service is reached.
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { launchVerificationServer, runControlSeira } from "../scripts/control-seira.ts";
import { FAKE_DESKTOP_TOKEN, fakePagesService } from "./testing/fake-pages.ts";
import { readJsonLines } from "./testing/json-lines.ts";

const owner = randomBytes(32).toString("base64url");
const CAPABILITY_KEY = randomBytes(16).toString("hex");
const realFetch = globalThis.fetch;
let stub: Awaited<ReturnType<typeof serveStub>>;
let fixture: Awaited<ReturnType<typeof launchVerificationServer>>;

async function serveStub() {
  let service!: ReturnType<typeof fakePagesService>;
  let hold: { committed: boolean; arrived: () => void; aborted: () => void; released: Promise<void> } | null = null;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    let gone = false;
    res.once("close", () => { if (!res.writableEnded) { gone = true; held?.aborted(); } });
    const held = req.method === "PUT" ? hold : null;
    if (held) hold = null;
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", async () => {
      const body = Buffer.concat(chunks);
      if (held && !held.committed) {
        held.arrived();
        await held.released;
        if (gone) return;
      }
      const answer = await service.fetch(new Request(`${url}${req.url}`, { method: req.method, headers: req.headers as Record<string, string>,
        ...(body.length ? { body } : {}) })).catch(() => new Response("{}", { status: 404 }));
      if (held?.committed) {
        held.arrived();
        await held.released;
        if (gone) return;
      }
      res.writeHead(answer.status, { "content-type": "application/json" });
      res.end(Buffer.from(await answer.arrayBuffer()));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no stub port");
  const url = `http://127.0.0.1:${address.port}`;
  service = fakePagesService({ admin: url, upload: url });
  /** Keeps the next upload unanswered until `release`, the way a large upload is still in flight. */
  const holdUpload = (committed: boolean) => {
    let arrived!: () => void, aborted!: () => void, release!: () => void;
    const upload = { arrived: new Promise<void>((resolve) => { arrived = resolve; }), aborted: new Promise<void>((resolve) => { aborted = resolve; }), release: () => release() };
    hold = { committed, arrived, aborted, released: new Promise<void>((resolve) => { release = resolve; }) };
    return upload;
  };
  return { server, url, service, holdUpload };
}

beforeAll(async () => {
  stub = await serveStub();
  globalThis.fetch = (input, init = {}) => realFetch(input, { ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), "x-seira-desktop-owner": owner } });
  fixture = await launchVerificationServer({ ...process.env, SEIRA_TEST_DESKTOP_OWNER_TOKEN: owner, SEIRA_TEST_INTERNAL_CAPABILITY_KEY: CAPABILITY_KEY,
    SEIRA_TEST_DESKTOP_PAGES_ACCESS: JSON.stringify({ url: `${stub.url}/api/cloud/pages/token`, token: FAKE_DESKTOP_TOKEN }) }, undefined, undefined, undefined, undefined, { scripted: true });
}, 90_000);
afterAll(async () => {
  globalThis.fetch = realFetch;
  stub?.server.close();
  await fixture?.close();
});

it("publishes a bot's page to a link shown inline, keeps the link and the card on a republish, and unpublishes it from the card", async () => {
  const cli = (...args: string[]) => runControlSeira(args, { env: { SEIRA_URL: fixture.info.url } }) as Promise<any>;
  const api = async (path: string, init: RequestInit = {}) => (await fetch(`${fixture.info.url}${path}`, { ...init, headers: { "content-type": "application/json" } })).json() as Promise<any>;
  const planPath = join(fixture.info.dataDir, "room-plan.json");
  const bot = (await cli("new-bot", "--name", "Publisher")).bot;
  const site = join(fixture.info.dataDir, "workspaces", bot.id, "site");
  mkdirSync(site, { recursive: true });
  writeFileSync(join(site, "index.html"), "<!doctype html><h1>Bake sale</h1>");
  const turn = async (steps: Array<{ tool: string; arguments: unknown }>) => {
    writeFileSync(planPath, JSON.stringify({ [bot.id]: { steps, reply: "Done." } }));
    await cli("send", "--bot", bot.id, "--task", bot.activeTaskId, "--text", "Make me a page for the bake sale and share it.");
    expect((await cli("wait", "--bot", bot.id, "--task", bot.activeTaskId, "--timeout", "30")).status).toBe("settled");
    const evidence = readJsonLines(`${planPath}.evidence.jsonl`).filter((entry: any) => entry.botId === bot.id).at(-1).evidence;
    return { tools: evidence[0].result.tools.map((tool: any) => tool.name) as string[],
      results: evidence.filter((entry: any) => entry.step).map((entry: any) => entry.response.result.content[0].text as string) };
  };

  const first = await turn([{ tool: "publish_page", arguments: { path: "site", title: "Bake sale" } }]);
  expect(first.tools).toEqual(expect.arrayContaining(["publish_page", "unpublish_page"]));
  const [pageId] = [...stub.service.pages.keys()];
  const url = `https://${pageId}.seira.page/`;
  expect(first.results[0]).toContain(`Published “Bake sale” at ${url}`);
  expect(stub.service.minted).toEqual([{ action: "create", caller: "desktop" }]);

  writeFileSync(join(site, "index.html"), "<!doctype html><h1>Bake sale, Saturday</h1>");
  const second = await turn([{ tool: "publish_page", arguments: { path: "site", title: "Bake sale" } }]);
  expect(second.results[0]).toContain(`Updated “Bake sale” at the same link: ${url}`);
  expect(stub.service.pages.get(pageId!)!.files.get("index.html")).toBe("<!doctype html><h1>Bake sale, Saturday</h1>");

  // The page shows in the chat as one inline card with its link; publishing the same folder again updates that card.
  const thread = await api(`/api/threads/${bot.activeTaskId}/messages?limit=50`);
  const cards = thread.messages.filter((message: any) => message.publishedPage);
  expect(cards.map((message: any) => [message.kind, message.text, message.publishedPage.state, message.publishedPage.url, message.app?.rev])).toEqual([
    ["app", "[App] Bake sale\nBake sale, Saturday", "live", url, 1]]);
  const doc = await api(`/api/threads/${bot.activeTaskId}/messages/${cards[0].id}/app`);
  expect(doc.srcdoc).toContain("<h1>Bake sale, Saturday</h1>");

  expect(await api(`/api/published-pages/${pageId}/unpublish`, { method: "POST", body: "{}" })).toMatchObject({ ok: true, card: { state: "unpublished" } });
  expect(stub.service.pages.size).toBe(0);
  const after = await api(`/api/threads/${bot.activeTaskId}/messages?limit=50`);
  expect(after.messages.filter((message: any) => message.publishedPage).map((message: any) => [message.kind, message.text, message.publishedPage.state]))
    .toEqual([["app", "[App] Bake sale\nBake sale, Saturday", "unpublished"]]);
}, 120_000);

it.each([false, true])("keeps an Unpublish card when Stop aborts an upload whose Worker committed: %s", async (committed) => {
  const cli = (...args: string[]) => runControlSeira(args, { env: { SEIRA_URL: fixture.info.url } }) as Promise<any>;
  const api = async (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
    fetch(`${fixture.info.url}${path}`, { ...init, headers: { "content-type": "application/json", ...init.headers } });
  const bot = (await cli("new-bot", "--name", "Stopped publisher")).bot;
  const site = join(fixture.info.dataDir, "workspaces", bot.id, "site");
  mkdirSync(site, { recursive: true });
  writeFileSync(join(site, "index.html"), "<!doctype html><h1>Draft</h1>");
  const minted = await api("/api/testing/internal-capability", { method: "POST", headers: { "x-seira-test-capability": CAPABILITY_KEY },
    body: JSON.stringify({ botId: bot.id, threadId: bot.activeTaskId }) });
  const { token } = await minted.json() as { token: string };
  const pagesBefore = stub.service.pages.size;
  const upload = stub.holdUpload(committed);

  const published = api("/api/internal/pages/publish", { method: "POST", headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ path: "site", title: "Draft" }) });
  await upload.arrived;
  const storePath = join(fixture.info.dataDir, "published-pages.json");
  const records = existsSync(storePath) ? JSON.parse(readFileSync(storePath, "utf8")).pages : [];
  const record = records.find((page: any) => page.botId === bot.id);
  expect(stub.service.pages.size).toBe(pagesBefore + Number(committed));
  expect((await api(`/api/bots/${bot.id}/interrupt`, { method: "POST", body: JSON.stringify({ threadId: bot.activeTaskId }) })).status).toBe(200);
  const outcome = await Promise.race([upload.aborted.then(() => "aborted"), new Promise((resolve) => setTimeout(resolve, 2_000, "still uploading"))]);
  upload.release();

  expect(outcome).toBe("aborted");
  expect((await published).status).not.toBe(200);
  expect(record).toMatchObject({ uncertain: true, title: "Draft" });
  expect(stub.service.pages.size).toBe(pagesBefore + Number(committed));
  const thread = await (await api(`/api/threads/${bot.activeTaskId}/messages?limit=50`)).json() as any;
  const cards = thread.messages.filter((message: any) => message.publishedPage);
  expect(cards).toHaveLength(1);
  expect(cards[0].publishedPage).toMatchObject({ state: "live", pageId: record.pageId, uncertain: true });
  expect(await (await api(`/api/published-pages/${record.pageId}/unpublish`, { method: "POST", body: "{}" })).json())
    .toMatchObject({ ok: true, card: { state: "unpublished" } });
  expect(stub.service.pages.size).toBe(pagesBefore);
  const after = await (await api(`/api/threads/${bot.activeTaskId}/messages?limit=50`)).json() as any;
  expect(after.messages.find((message: any) => message.id === cards[0].id).publishedPage.state).toBe("unpublished");
  expect(JSON.parse(readFileSync(join(fixture.info.dataDir, "published-pages.json"), "utf8")).pages.some((page: any) => page.pageId === record.pageId)).toBe(false);
}, 60_000);
async function threadRoom(name: string, script: unknown[]) {
  const cli = (...args: string[]) => runControlSeira(args, { env: { SEIRA_URL: fixture.info.url } }) as Promise<any>;
  const api = async (path: string, body?: unknown) => (await fetch(`${fixture.info.url}${path}`, { headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) })).json() as Promise<any>;
  const bot = (await cli("new-bot", "--name", name)).bot;
  const folder = join(fixture.info.dataDir, "workspaces", bot.id);
  writeFileSync(join(fixture.info.dataDir, "room-plan.json"), JSON.stringify({ [bot.id]: { script } }));
  const room = (await api("/api/groups", { name: `${name} room`, memberIds: [bot.id], setup: { bulletin: "", defaultResponder: { kind: "member", botId: bot.id } } })).group;
  const send = async (text: string, extra: Record<string, unknown> = {}) => (await api(`/api/groups/${room.id}/messages`, { text, threadId: room.threadId, ...extra })).message;
  const settled = async () => expect((await cli("wait", "--channel", room.id, "--timeout", "30")).status).toBe("settled");
  const say = async (text: string, extra: Record<string, unknown> = {}) => { const sent = await send(text, extra); await settled(); return sent; };
  const botLines = async () => (await api(`/api/threads/${room.threadId}/messages?limit=100`)).messages.filter((message: any) => message.role === "bot");
  return { api, bot, folder, room, send, settled, say, botLines };
}

const one = (what: string, found: any[]) => { expect(found, what).toHaveLength(1); return found[0]; };

it("posts what a room turn shares, attaches and publishes in the thread of the line it answers", async () => {
  const { bot, folder, say, botLines } = await threadRoom("Thread publisher", [
    { key: "P0", match: ["T992-ROOT"], steps: [{ tool: "publish_page", arguments: { path: "flyer", title: "Flyer" } }], reply: "T992-OPENED: the thread starts here." },
    { key: "P1", match: ["T992-ASK"], steps: [
      { tool: "share", arguments: { action: "export" } },
      { tool: "attach_file", arguments: { path: "flyer.csv" } },
      { tool: "publish_page", arguments: { path: "flyer", title: "Flyer" } },
    ], reply: "T992-DONE: shared, attached and published." },
  ]);
  mkdirSync(join(folder, "flyer"), { recursive: true });
  writeFileSync(join(folder, "flyer", "index.html"), "<!doctype html><h1>Flyer</h1>");
  writeFileSync(join(folder, "flyer.csv"), "item,price\ncake,3\n");
  const root = await say("T992-ROOT: publish the flyer page here and open a thread for it.");
  await say("T992-ASK: export yourself as a template, attach flyer.csv and publish the flyer page again.", { threadRootId: root.id });

  const lines = await botLines();
  const template = one("template card", lines.filter((message: any) => message.template));
  const attached = one("attached file", lines.filter((message: any) => message.attachments?.some((file: any) => file.name === "flyer.csv")));
  const pages = lines.filter((message: any) => message.publishedPage);
  const url = pages[0]?.publishedPage.url;
  expect(pages.map((message: any) => [message.kind, message.threadRootId, message.publishedPage.state, message.publishedPage.url]))
    .toEqual([["app", undefined, "live", url], ["app", root.id, "live", url]]);
  const said = (text: string) => lines.filter((message: any) => message.kind === "text" && String(message.text).includes(text));
  const answer = one("answer", said("T992-DONE"));
  expect([template, attached, pages[1], answer].map((message: any) => [message.from?.botId, message.threadRootId]))
    .toEqual(Array(4).fill([bot.id, root.id]));
  expect(one("room answer", said("T992-OPENED")).threadRootId).toBeUndefined();
}, 120_000);

it("keeps the Unpublish card in the thread of the turn that published it when the page outlives that turn", async () => {
  const ready = join(fixture.info.dataDir, "t992-late-ready"), gate = join(fixture.info.dataDir, "t992-late-gate");
  const { api, bot, folder, room, send, settled, say, botLines } = await threadRoom("Late thread publisher", [
    { key: "L0", match: ["T992-LATE-ROOT"], reply: "T992-LATE-OPENED" },
    { key: "L1", match: ["T992-LATE-ASK"], readyFile: ready, gateFile: gate, reply: "T992-LATE-DONE" },
  ]);
  mkdirSync(join(folder, "notice"), { recursive: true });
  writeFileSync(join(folder, "notice", "index.html"), "<!doctype html><h1>Notice</h1>");
  const root = await say("T992-LATE-ROOT: open a thread for the notice.");
  await send("T992-LATE-ASK: publish the notice page.", { threadRootId: root.id });
  await expect.poll(() => existsSync(ready), { timeout: 30_000 }).toBe(true);
  const internal = (path: string, init: { headers: Record<string, string>; body: unknown }) => fetch(`${fixture.info.url}${path}`,
    { method: "POST", headers: { "content-type": "application/json", ...init.headers }, body: JSON.stringify(init.body) });
  const { token } = await (await internal("/api/testing/internal-capability", { headers: { "x-seira-test-capability": CAPABILITY_KEY },
    body: { botId: bot.id, threadId: room.threadId } })).json() as { token: string };
  const upload = stub.holdUpload(true);
  const published = internal("/api/internal/pages/publish", { headers: { authorization: `Bearer ${token}` }, body: { path: "notice", title: "Notice" } });
  await upload.arrived;
  writeFileSync(gate, "open");
  await settled();
  upload.release();
  expect((await published).status).not.toBe(200);

  const card = one("Unpublish card", (await botLines()).filter((message: any) => message.publishedPage));
  expect(card).toMatchObject({ threadRootId: root.id, publishedPage: { state: "live", uncertain: true } });
  expect(await api(`/api/published-pages/${card.publishedPage.pageId}/unpublish`, {})).toMatchObject({ ok: true, card: { state: "unpublished" } });
}, 90_000);
