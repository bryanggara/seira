import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

import { launchVerificationServer, runControlSeira, verificationServerArgs, verificationServerEnvironment } from "../scripts/control-seira.ts";
import { personKey } from "./person-key.ts";
import { waitForExit } from "./testing/cleanup.ts";
import { hostTimeout } from "./testing/host-timeout.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PRIVATE = "PRIVATE-OWNER-MARKER-7f3a";
const TITLE = "OWNER-TITLE-MARKER-2c9e";
const ABOUT = "OWNER-ABOUT-MARKER-5b1d";
const SHARED = "SHARED-MEMBER-MARKER-9d4e";
const GUEST = personKey({ id: "", email: "guest@example.test" });

it("gives a member's direct and room turns only the instructions the owner shares with members", async () => {
  const owner = randomBytes(32).toString("base64url");
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init = {}) => realFetch(input, { ...init,
    headers: { ...Object.fromEntries(new Headers(init.headers)), "x-seira-desktop-owner": owner } });
  const parentEnv = { ...process.env, SEIRA_TEST_DESKTOP_OWNER_TOKEN: owner, FAKE_CLAUDE_VERSION: "2.1.284" };
  const fixture = await launchVerificationServer(parentEnv);
  const { url, dataDir } = fixture.info;
  let server: ChildProcess = fixture.child;
  let restarted = false;
  try {
    const api = async (method: string, path: string, body?: unknown) => {
      const response = await fetch(url + path, { method, headers: { "content-type": "application/json", origin: url },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const result = await response.json() as any;
      expect(response.ok, `${method} ${path}: ${JSON.stringify(result)}`).toBe(true);
      return result;
    };
    const control = (...args: string[]) => runControlSeira([...args, "--url", url]) as Promise<any>;
    const turnInputs = () => {
      // The launch environment holds fixture tokens; everything else the engine got stays in the check.
      const { env: _env, ...dump } = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8"));
      return { system: String(dump.systemPrompt ?? ""), all: JSON.stringify(dump) };
    };
    const direct = async (threadId: string, text: string) => {
      await control("send", "--bot", bot.id, "--task", threadId, "--text", text);
      expect((await control("wait", "--bot", bot.id, "--task", threadId, "--timeout", "30")).status).toBe("settled");
      return turnInputs();
    };
    const room = async (groupId: string, text: string) => {
      await control("send-channel", "--channel", groupId, "--text", text);
      expect((await control("wait", "--channel", groupId, "--timeout", "30")).status).toBe("settled");
      return turnInputs();
    };
    const newRoom = async (name: string) => (await api("POST", "/api/groups", {
      name, memberIds: [bot.id], setup: { bulletin: "", defaultResponder: { kind: "member", botId: bot.id } },
    })).group as { id: string; threadId: string };

    const bot = (await control("new-bot", "--name", "Scout")).bot as { id: string; activeTaskId: string };
    const ownerTask = bot.activeTaskId;
    await api("PATCH", `/api/bots/${bot.id}`, { soul: `Keep the owner's ledger. ${PRIVATE}`, title: TITLE, description: ABOUT,
      memberInstructions: `Help guests find the kitchen. ${SHARED}` });
    const { task: guestTask } = await api("POST", `/api/bots/${bot.id}/tasks`, { title: "Guest chat" });
    const guestRoom = await newRoom("Guest room");
    const ownerRoom = await newRoom("Owner room");

    await waitForExit(server, { signal: "SIGTERM" });
    const configPath = join(dataDir, "config.json");
    writeFileSync(configPath, JSON.stringify({ ...JSON.parse(readFileSync(configPath, "utf8")), shareComputer: { enabled: true } }, null, 2));
    writeFileSync(join(dataDir, "thread-starters.json"), JSON.stringify({ [guestTask.threadId]: GUEST, [guestRoom.threadId]: GUEST }), { mode: 0o600 });
    const env = verificationServerEnvironment(parentEnv, dataDir, Number(new URL(url).port));
    const log = openSync(fixture.info.logPath, "a", 0o600);
    server = spawn(process.execPath, verificationServerArgs(env), { cwd: ROOT, env, stdio: ["ignore", log, log] });
    restarted = true;
    closeSync(log);
    await expect.poll(async () => {
      try { return (await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1_000) })).ok; } catch { return false; }
    }, { timeout: hostTimeout(30_000) }).toBe(true);

    const memberDirect = await direct(guestTask.threadId, "Where is the kitchen?");
    expect(memberDirect.system).toContain("Scout");
    expect(memberDirect.system).toContain(SHARED);
    for (const marker of [PRIVATE, TITLE, ABOUT]) expect(memberDirect.all, marker).not.toContain(marker);

    const ownerDirect = await direct(ownerTask, "What do you keep?");
    for (const marker of [PRIVATE, TITLE, ABOUT]) expect(ownerDirect.system, marker).toContain(marker);
    expect(ownerDirect.system).not.toContain(SHARED);

    const memberRoom = await room(guestRoom.id, "Where is the kitchen?");
    expect(memberRoom.system).toContain("Scout");
    expect(memberRoom.system).toContain(SHARED);
    for (const marker of [PRIVATE, TITLE, ABOUT]) expect(memberRoom.all, marker).not.toContain(marker);

    const ownerRoomTurn = await room(ownerRoom.id, "What do you keep?");
    for (const marker of [PRIVATE, TITLE, ABOUT]) expect(ownerRoomTurn.system, marker).toContain(marker);
    expect(ownerRoomTurn.system).not.toContain(SHARED);

    await api("PATCH", `/api/bots/${bot.id}`, { memberInstructions: "" });
    for (const empty of [await direct(guestTask.threadId, "Anything new?"), await room(guestRoom.id, "Anything new?")]) {
      expect(empty.system).toContain("Scout");
      for (const marker of [PRIVATE, TITLE, ABOUT, SHARED]) expect(empty.all, marker).not.toContain(marker);
    }
    expect((await direct(ownerTask, "Still there?")).system).toContain(PRIVATE);
  } finally {
    globalThis.fetch = realFetch;
    if (restarted) await waitForExit(server, { signal: "SIGTERM" });
    await fixture.close();
  }
}, hostTimeout(150_000));
