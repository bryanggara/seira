import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlSeira, verificationServerEnvironment } from "../scripts/control-seira.ts";
import { antigravityTokenPath } from "./drivers/antigravity-acp.ts";
import { waitForExit } from "./testing/cleanup.ts";

const model = "gemini-3.8-flash-high";
const validationError = "messages.27.content.4.tool_use.input: Field required";

it.each(["rpc", "native log"])("rebuilds rejected Antigravity history on the next message (%s)", async (source) => {
  const fixture = await launchVerificationServer();
  const { dataDir, url, logPath } = fixture.info;
  const cli = join(dataDir, "fake-antigravity.ts");
  const rpcFile = join(dataDir, "rpc.jsonl");
  const stepsFile = join(dataDir, "steps.json");
  const failureFile = join(dataDir, "failure.json");
  const dump = join(dataDir, "dump.json");
  const evidence: unknown[] = [{ source, url }];
  let server: ChildProcess | undefined;

  const control = async (...args: string[]) => {
    const result = await runControlSeira([...args, "--url", url]) as any;
    evidence.push({ command: args, result });
    return result;
  };
  const calls = () => readFileSync(rpcFile, "utf8").trim().split("\n")
    .map((line) => JSON.parse(line) as { pid: number; method: string });
  const prompts = () => calls().filter(({ method }) => method === "session/prompt");
  const writeSteps = (message: string) => {
    writeFileSync(stepsFile, JSON.stringify([[17, `Agent execution error: ${message}`]]));
  };
  const corruptHistory = () => {
    if (source === "rpc") {
      writeFileSync(failureFile, JSON.stringify({ code: -32603, message: "Agent execution error", data: { details: validationError } }));
    } else {
      writeSteps(`Error 0, Message: ${validationError}, Status:`);
    }
  };

  try {
    await waitForExit(fixture.child, { signal: "SIGTERM" });
    const configPath = join(dataDir, "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    config.instances.antigravity = {
      driver: "antigravityAgent",
      config: { cli },
      environment: {
        FAKE_ACP_AUTH_METHOD: "oauth-personal", FAKE_ACP_MODELS: model, FAKE_ACP_MODES: "default,yolo", FAKE_ACP_TEXT_REPLY: "fixture reply",
        FAKE_ACP_DUMP: dump, FAKE_ACP_DUMP_PROMPT: "1", FAKE_ACP_RPC_APPEND_FILE: rpcFile,
        FAKE_ACP_RPC_FAILURE_FILE: failureFile, FAKE_ACP_AGY_STEPS_FILE: stepsFile,
      },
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
    }, { timeout: 20_000 }).toBe(true);

    const { bot } = await control("new-bot", "--name", "Antigravity fixture");
    const thread = bot.activeTaskId;
    const selection = await fetch(url + `/api/bots/${bot.id}/tasks/${thread}`, {
      method: "PATCH", headers: { "content-type": "application/json", origin: url },
      body: JSON.stringify({ modelSelection: { instanceId: "antigravity", model } }),
    });
    expect(selection.ok, await selection.text()).toBe(true);
    const fullAccess = await fetch(url + `/api/bots/${bot.id}`, {
      method: "PATCH", headers: { "content-type": "application/json", origin: url },
      body: JSON.stringify({ approvalMode: "full", applyToAllThreads: true }),
    });
    expect(fullAccess.ok, await fullAccess.text()).toBe(true);
    const send = async (text: string, fails = false) => {
      await control("send", "--bot", bot.id, "--task", thread, "--text", text);
      const { status } = await control("wait", "--bot", bot.id, "--task", thread, "--timeout", "30");
      expect(fails ? ["failed", "settled"] : ["settled"]).toContain(status);
    };
    const messages = async () => {
      const response = await fetch(url + `/api/threads/${thread}/messages?limit=100`);
      expect(response.ok).toBe(true);
      const { messages } = await response.json() as { messages: Array<{ role: string; text?: string; turnSucceeded?: boolean; tool?: { name: string; ok?: boolean } }> };
      evidence.push({ messages });
      return messages;
    };
    const lastPrompt = () => JSON.stringify(JSON.parse(readFileSync(`${dump}.prompt.json`, "utf8")));
    const first = "Remember the fixture history.";
    const failed = "This prompt encounters corrupted history.";
    const next = "Continue with the same conversation.";

    await send(first);
    expect((await messages()).findLast((line) => line.role === "bot")?.turnSucceeded).toBe(true);
    const originalProcess = prompts()[0]?.pid;

    corruptHistory();
    await send(failed, true);
    expect((await messages()).some((line) => line.tool?.ok === false && line.tool.name.includes(validationError))).toBe(true);
    expect(prompts()).toHaveLength(2);
    expect(prompts()[1]?.pid).toBe(originalProcess);
    rmSync(source === "rpc" ? failureFile : stepsFile);

    await send(next);
    expect(prompts()).toHaveLength(3);
    const rebuiltProcess = prompts()[2]?.pid;
    expect(rebuiltProcess).not.toBe(originalProcess);
    const rebuilt = calls().filter(({ pid }) => pid === rebuiltProcess).map(({ method }) => method);
    expect(rebuilt.filter((method) => method === "session/new")).toHaveLength(1);
    expect(rebuilt).not.toContain("session/resume");
    const replay = lastPrompt();
    expect(replay).toContain(first);
    expect(replay).toContain(failed);
    expect(replay.split(next)).toHaveLength(2);
    expect((await messages()).findLast((line) => line.role === "bot")?.turnSucceeded).toBe(true);
    evidence.push({ replay });

    writeSteps("Error 400, Message: Request contains an invalid argument., Status: INVALID_ARGUMENT");
    await send("An unrelated error.", true);
    expect((await messages()).some((line) => line.tool?.ok === false && line.tool.name.includes("stopped with an error"))).toBe(true);
    rmSync(stepsFile);
    await send("Continue after the unrelated error.");
    expect(prompts()).toHaveLength(5);
    expect(prompts().slice(2).every(({ pid }) => pid === rebuiltProcess)).toBe(true);
    expect(lastPrompt()).not.toContain(first);
    expect((await messages()).findLast((line) => line.role === "bot")?.turnSucceeded).toBe(true);

    corruptHistory();
    await send("Corrupt this session again.", true);
    await send("The rebuilt session also returns the validation error.", true);
    expect(prompts()).toHaveLength(7);
    const repeatedFailure = prompts()[6]?.pid;
    expect(repeatedFailure).not.toBe(rebuiltProcess);
    expect(calls().filter(({ pid, method }) => pid === repeatedFailure && method === "session/new")).toHaveLength(1);
    expect((await messages()).filter((line) => line.tool?.ok === false && line.tool.name.includes(validationError))).toHaveLength(3);
  } finally {
    const evidencePath = `${logPath}.antigravity-recovery.json`;
    evidence.push({ calls: existsSync(rpcFile) ? calls() : [] });
    writeFileSync(evidencePath, JSON.stringify(evidence, null, 2));
    await waitForExit(server, { signal: "SIGTERM" });
    await fixture.close();
    console.info(JSON.stringify({ logPath, evidencePath, fixtureRemoved: !existsSync(dataDir) }));
  }
}, 90_000);
