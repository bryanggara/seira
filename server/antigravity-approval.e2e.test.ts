import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlSeira, verificationServerEnvironment } from "../scripts/control-seira.ts";
import { antigravityTokenPath } from "./drivers/antigravity-acp.ts";
import { waitForExit } from "./testing/cleanup.ts";

const model = "gemini-3.8-flash-high";
type Level = "ask" | "full";

/** A server with one Antigravity bot whose levels the test sets through the same API the apps use. */
async function withBot(instanceConfig: Record<string, unknown>, run: (api: {
  setLevel: (level: Level, allThreads: boolean) => Promise<void>;
  levels: () => Promise<{ bot: string; task: string | undefined }>;
  send: (text: string) => Promise<string>;
  prompts: () => number;
}) => Promise<void>) {
  const fixture = await launchVerificationServer();
  const { dataDir, url, logPath } = fixture.info;
  const cli = join(dataDir, "fake-antigravity.ts");
  const rpcFile = join(dataDir, "rpc.jsonl");
  let server: ChildProcess | undefined;
  const control = async (...args: string[]) => await runControlSeira([...args, "--url", url]) as any;
  try {
    await waitForExit(fixture.child, { signal: "SIGTERM" });
    const configPath = join(dataDir, "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    config.instances.antigravity = {
      driver: "antigravityAgent",
      config: { cli, ...instanceConfig },
      environment: { FAKE_ACP_AUTH_METHOD: "oauth-personal", FAKE_ACP_MODELS: model, FAKE_ACP_MODES: "default,yolo", FAKE_ACP_TEXT_REPLY: "fixture reply", FAKE_ACP_RPC_APPEND_FILE: rpcFile },
    };
    writeFileSync(configPath, JSON.stringify(config));
    const fake = fileURLToPath(new URL("./testing/fake-acp-cli.ts", import.meta.url));
    const harness = join(dataDir, process.platform === "win32" ? "localharness_external.exe" : "localharness_external");
    copyFileSync(fake, cli);
    copyFileSync(fake, harness);
    chmodSync(cli, 0o755);
    chmodSync(harness, 0o755);
    const token = antigravityTokenPath("antigravity", dataDir);
    mkdirSync(dirname(token), { recursive: true });
    writeFileSync(token, "{}", { mode: 0o600 });
    const log = openSync(logPath, "a", 0o600);
    server = spawn(process.execPath, ["--experimental-strip-types", fileURLToPath(new URL("./index.ts", import.meta.url))], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: verificationServerEnvironment({}, dataDir, Number(new URL(url).port)), stdio: ["ignore", log, log],
    });
    closeSync(log);
    await expect.poll(async () => {
      try { return (await fetch(url + "/api/health", { signal: AbortSignal.timeout(1_000) })).ok; } catch { return false; }
    }, { timeout: 60_000 }).toBe(true);

    const { bot } = await control("new-bot", "--name", "Antigravity fixture");
    const thread = bot.activeTaskId as string;
    const patch = async (path: string, body: unknown) => {
      const response = await fetch(url + path, { method: "PATCH", headers: { "content-type": "application/json", origin: url }, body: JSON.stringify(body) });
      expect(response.ok, await response.text()).toBe(true);
    };
    await patch(`/api/bots/${bot.id}/tasks/${thread}`, { modelSelection: { instanceId: "antigravity", model } });
    const prompts = () => existsSync(rpcFile)
      ? readFileSync(rpcFile, "utf8").trim().split("\n").filter(Boolean).filter((line) => JSON.parse(line).method === "session/prompt").length
      : 0;
    await run({
      setLevel: (level, allThreads) => patch(`/api/bots/${bot.id}`, { approvalMode: level, ...(allThreads ? { applyToAllThreads: true } : {}) }),
      levels: async () => {
        const { bots } = await (await fetch(url + "/api/bots")).json() as { bots: Array<{ id: string; approvalMode: string; tasks?: Array<{ threadId: string; approvalMode?: string }> }> };
        const stored = bots.find((candidate) => candidate.id === bot.id)!;
        return { bot: stored.approvalMode, task: stored.tasks?.find((task) => task.threadId === thread)?.approvalMode };
      },
      send: async (text) => {
        await control("send", "--bot", bot.id, "--task", thread, "--text", text);
        return (await control("wait", "--bot", bot.id, "--task", thread, "--timeout", "30")).status as string;
      },
      prompts,
    });
  } finally {
    await waitForExit(server, { signal: "SIGTERM" });
    await fixture.close();
  }
}

it("keeps working for a bot on Full access, and stores the level unchanged", async () => {
  await withBot({}, async ({ setLevel, levels, send, prompts }) => {
    await setLevel("full", true);
    expect(await levels()).toEqual({ bot: "full", task: "full" });
    expect(await send("hello")).toBe("settled");
    expect(prompts()).toBe(1);
    expect(await levels()).toEqual({ bot: "full", task: "full" });
  });
}, 90_000);

it("keeps working for a bot on Full access under the legacy instance setting", async () => {
  await withBot({ fullAuto: true }, async ({ setLevel, levels, send, prompts }) => {
    await setLevel("full", true);
    expect(await send("hello")).toBe("settled");
    expect(prompts()).toBe(1);
    expect(await levels()).toEqual({ bot: "full", task: "full" });
  });
}, 90_000);

it.each([{ legacy: {} }, { legacy: { fullAuto: true } }])("stops a bot on Ask before the prompt and never raises the level (instance setting %j)", async ({ legacy }) => {
  await withBot(legacy, async ({ setLevel, levels, send, prompts }) => {
    await setLevel("ask", true);
    expect(["failed", "settled"]).toContain(await send("hello"));
    expect(prompts()).toBe(0);
    expect(await levels()).toEqual({ bot: "ask", task: "ask" });
  });
}, 90_000);

it("stops a thread set to Ask on a Full access bot, and stores both levels unchanged", async () => {
  await withBot({}, async ({ setLevel, levels, send, prompts }) => {
    await setLevel("ask", true);
    await setLevel("full", false);
    expect(await levels()).toEqual({ bot: "full", task: "ask" });
    expect(["failed", "settled"]).toContain(await send("hello"));
    expect(prompts()).toBe(0);
    expect(await levels()).toEqual({ bot: "full", task: "ask" });
  });
}, 90_000);

it("runs a thread the owner set to Full access on an Ask bot, and stores both levels unchanged", async () => {
  await withBot({}, async ({ setLevel, levels, send, prompts }) => {
    await setLevel("full", true);
    await setLevel("ask", false);
    expect(await levels()).toEqual({ bot: "ask", task: "full" });
    expect(await send("hello")).toBe("settled");
    expect(prompts()).toBe(1);
    expect(await levels()).toEqual({ bot: "ask", task: "full" });
  });
}, 90_000);
