// A real server that starts on a data folder with a whiteboard deleted 31 days ago.
import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

import { launchVerificationServer, verificationServerArgs, verificationServerEnvironment, type VerificationServer } from "../scripts/control-seira.ts";
import type { WhiteboardAuthor, WhiteboardElement } from "../shared/whiteboard.ts";
import { waitForExit } from "./testing/cleanup.ts";
import { readRegistry, writeRegistry } from "./testing/registry.ts";
import { openWhiteboardStore } from "./whiteboards/store.ts";

const PERSON: WhiteboardAuthor = { kind: "person", id: "p_rama" };
const DAY = 24 * 60 * 60 * 1000;
const FREE = "own-picture.png";
const KEPT = "kept-avatar.png";
const LIVE = "live-board-picture.png";

let fixture: VerificationServer;
let child: ChildProcess | undefined;
let url: string;
let dataDir: string;

const picture = (name: string) => join(dataDir, "attachments", name);
const image = (id: string, attachment: string) =>
  ({ id, page: "p1", z: id, rev: 1, by: PERSON, updatedAt: 1, type: "image", x: 0, y: 0, w: 50, h: 50, alt: "", attachment }) as unknown as WhiteboardElement;

beforeAll(async () => {
  fixture = await launchVerificationServer({});
  ({ url, dataDir } = fixture.info);
  const made = await fetch(`${url}/api/bots`, { method: "POST", headers: { "content-type": "application/json", origin: url }, body: JSON.stringify({ name: "Keeper" }), signal: AbortSignal.timeout(15_000) });
  expect(made.status).toBe(201);
  const keeper = ((await made.json()) as { bot: { id: string } }).bot.id;
  await waitForExit(fixture.child, { signal: "SIGTERM" });
  mkdirSync(join(dataDir, "attachments"), { recursive: true });
  for (const name of [FREE, KEPT, LIVE]) writeFileSync(picture(name), "x");
  const past = Date.now() - 40 * DAY;
  const store = openWhiteboardStore(dataDir, { now: () => past });
  const pages = [{ id: "p1", name: "Page 1", at: 1 }];
  store.create({ id: "expired", threadId: "t-old", title: "Old", pages, creator: PERSON });
  store.commit("expired", { upserts: [image("a", FREE), image("b", KEPT), image("c", LIVE)], removed: [], now: past });
  store.create({ id: "live", threadId: "t-live", title: "Live", pages, creator: PERSON });
  store.commit("live", { upserts: [image("d", LIVE)], removed: [], now: past });
  store.remove("expired");
  store.close();
  const registry = readRegistry(dataDir);
  registry.bots.find((bot) => bot.id === keeper).avatarUrl = `/api/attachments/${KEPT}`;
  writeRegistry(dataDir, { bots: registry.bots });
  const env = verificationServerEnvironment({}, dataDir, Number(new URL(url).port));
  const log = openSync(fixture.info.logPath, "a", 0o600);
  child = spawn(process.execPath, verificationServerArgs(env), { cwd: join(import.meta.dirname, ".."), env, stdio: ["ignore", log, log] });
  closeSync(log);
  for (const deadline = Date.now() + 30_000; ;) {
    if (child.exitCode !== null) throw new Error(`restarted server exited; see ${fixture.info.logPath}`);
    try { if ((await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1000) })).ok) break; } catch {}
    if (Date.now() > deadline) throw new Error(`restarted server did not start; see ${fixture.info.logPath}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}, 90_000);

afterAll(async () => {
  await waitForExit(child, { signal: "SIGTERM" });
  await fixture?.close();
});

it("starts, releases the picture that only the expired board held, and keeps every picture that is still in use", async () => {
  await expect.poll(() => existsSync(picture(FREE)), { timeout: 30_000 }).toBe(false);
  expect(existsSync(picture(KEPT))).toBe(true);
  expect(existsSync(picture(LIVE))).toBe(true);
}, 60_000);
