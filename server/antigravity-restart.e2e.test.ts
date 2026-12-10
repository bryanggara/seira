import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, closeSync, copyFileSync, mkdirSync, mkdtempSync, openSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { verificationServerEnvironment } from "../scripts/control-seira.ts";
import { antigravityTokenPath } from "./drivers/antigravity-acp.ts";
import { removeTempDir } from "./testing/cleanup.ts";

const model = "gemini-3.8-flash-high";
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The real server, started and stopped as the app starts and stops it, on a data folder of its own. */
async function withServer(failDispose: string | null, run: (api: {
  start: () => Promise<void>;
  stopOrderly: () => Promise<number | null>;
  kill: () => Promise<void>;
  signedIn: () => Promise<boolean>;
  signIn: () => Promise<void>;
  storeToken: () => void;
}) => Promise<void>) {
  const dataDir = mkdtempSync(join(tmpdir(), "seira-antigravity-restart-"));
  mkdirSync(join(dataDir, "tmp"), { recursive: true });
  const port = await new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address() as { port: number };
      probe.close(() => resolve(free));
    });
  });
  const url = `http://127.0.0.1:${port}`;
  const logPath = join(dataDir, "server.log");
  let server: ChildProcess | undefined;
  try {
    const cli = join(dataDir, "fake-antigravity.ts");
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({
      instances: {
        antigravity: {
          driver: "antigravityAgent",
          config: { cli, fullAuto: true },
          environment: { FAKE_ACP_AUTH_METHOD: "oauth-personal", FAKE_ACP_MODELS: model, FAKE_ACP_MODES: "default,yolo" },
        },
        otherEngine: {
          driver: "antigravityAgent",
          config: { cli, fullAuto: true },
          environment: { FAKE_ACP_AUTH_METHOD: "oauth-personal", FAKE_ACP_MODELS: model, FAKE_ACP_MODES: "default,yolo" },
        },
      },
    }));
    const fake = fileURLToPath(new URL("./testing/fake-acp-cli.ts", import.meta.url));
    const harness = join(dataDir, process.platform === "win32" ? "localharness_external.exe" : "localharness_external");
    copyFileSync(fake, cli);
    copyFileSync(fake, harness);
    chmodSync(cli, 0o755);
    chmodSync(harness, 0o755);
    const token = antigravityTokenPath("antigravity", dataDir);
    const request = async (path: string, init?: RequestInit) => await fetch(url + path, { ...init, headers: { "content-type": "application/json", origin: url } });
    await run({
      start: async () => {
        const log = openSync(logPath, "a", 0o600);
        const hook = failDispose ? ["--import", pathToFileURL(join(ROOT, "server/testing/fail-provider-dispose.mjs")).href] : [];
        server = spawn(process.execPath, ["--experimental-strip-types", ...hook, join(ROOT, "server/index.ts")], {
          cwd: ROOT,
          env: { ...verificationServerEnvironment({}, dataDir, port), ...(failDispose ? { SEIRA_TEST_FAIL_DISPOSE: failDispose } : {}) },
          stdio: ["ignore", log, log],
        });
        closeSync(log);
        await expect.poll(async () => {
          try { return (await request("/api/health")).ok; } catch { return false; }
        }, { timeout: 120_000, interval: 500 }).toBe(true);
      },
      stopOrderly: async () => {
        const child = server!;
        const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
        child.kill("SIGTERM");
        return await exited;
      },
      kill: async () => {
        const child = server!;
        const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
        child.kill("SIGKILL");
        await exited;
      },
      signedIn: async () => {
        const { instances } = await (await request("/api/instances?fresh=1")).json() as { instances: Array<{ instanceId: string; snapshot?: { authenticated?: boolean } }> };
        return instances.find((instance) => instance.instanceId === "antigravity")?.snapshot?.authenticated === true;
      },
      signIn: async () => {
        const response = await request("/api/instances/antigravity/auth/start", { method: "POST", body: "{}" });
        expect(response.ok, await response.text()).toBe(true);
        expect(await (await request("/api/instances?fresh=1")).text()).toContain("antigravity");
      },
      storeToken: () => {
        mkdirSync(dirname(token), { recursive: true });
        writeFileSync(token, "{}", { mode: 0o600 });
      },
    });
  } finally {
    if (server && server.exitCode === null) {
      const gone = new Promise<void>((resolve) => server!.once("exit", () => resolve()));
      server.kill("SIGKILL");
      await gone;
    }
    await removeTempDir(dataDir);
  }
}

it("keeps an account with a stored token signed in after an orderly stop, and signs it out after a kill", async () => {
  await withServer(null, async ({ start, stopOrderly, kill, signedIn, storeToken }) => {
    storeToken();
    await start();
    expect(await signedIn()).toBe(true);
    expect(await stopOrderly()).toBe(0);
    await start();
    expect(await signedIn()).toBe(true);
    await kill();
    await start();
    expect(await signedIn()).toBe(false);
    expect(await stopOrderly()).toBe(0);
  });
}, 600_000);

it("keeps a first sign-in on a new account, with no state and no token, after an orderly stop", async () => {
  await withServer(null, async ({ start, stopOrderly, signedIn, signIn }) => {
    await start();
    expect(await signedIn()).toBe(false);
    await signIn();
    expect(await signedIn()).toBe(true);
    expect(await stopOrderly()).toBe(0);
    await start();
    expect(await signedIn()).toBe(true);
    expect(await stopOrderly()).toBe(0);
  });
}, 600_000);

it("signs a first sign-in out after a kill", async () => {
  await withServer(null, async ({ start, stopOrderly, kill, signedIn, signIn }) => {
    await start();
    await signIn();
    expect(await signedIn()).toBe(true);
    await kill();
    await start();
    expect(await signedIn()).toBe(false);
    expect(await stopOrderly()).toBe(0);
  });
}, 600_000);

it("reads a signed-in account as signed out when the Antigravity provider cannot stop at an orderly shutdown", async () => {
  await withServer("antigravity", async ({ start, stopOrderly, signedIn, signIn }) => {
    await start();
    await signIn();
    expect(await signedIn()).toBe(true);
    expect(await stopOrderly()).toBe(0);
    await start();
    expect(await signedIn()).toBe(false);
  });
}, 600_000);

it("reads a signed-in account as signed out when another provider cannot stop at an orderly shutdown", async () => {
  await withServer("otherEngine", async ({ start, stopOrderly, signedIn, signIn }) => {
    await start();
    await signIn();
    expect(await signedIn()).toBe(true);
    expect(await stopOrderly()).toBe(0);
    await start();
    expect(await signedIn()).toBe(false);
  });
}, 600_000);
