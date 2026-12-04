// A finished sign-in step changes what an engine reports: the next engine list probes its CLI again.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import { instanceConfigs, type AppConfig } from "../config.ts";
import type { ProviderAuthenticationStart, ProviderAuthenticationStatus } from "../contracts.ts";
import { ENGINE_LIST_REUSE_MS, ProviderRegistry } from "../harness/registry.ts";
import { json, readBody } from "../harness/http.ts";
import { ProviderAuthSessions } from "../provider-auth-sessions.ts";
import type { RequestAuth } from "../request-auth.ts";
import { makeFakeDriver } from "../testing/fake-driver.ts";
import { createInstanceRoutes, type InstanceRouteDeps } from "./instances.ts";
import { dispatchRoutes } from "./table.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

async function serve(extra: Partial<InstanceRouteDeps> = {}, auth: RequestAuth = { kind: "loopback", scopes: ["admin"] }) {
  const fake = makeFakeDriver();
  const registry = new ProviderRegistry([fake.driver]);
  await registry.load({ a: { driver: "fake" } });
  const sign = {
    start: { phase: "waiting", flowId: "flow-1", authorizationUrl: "https://example.test/sign-in", expiresAt: null } as ProviderAuthenticationStart,
    status: { phase: "waiting", flowId: "flow-1", authorizationUrl: null, expiresAt: null } as ProviderAuthenticationStatus,
  };
  Object.assign(registry.get("a")!, {
    startAuthentication: async () => ({ ...sign.start }),
    getAuthentication: async () => ({ ...sign.status }),
    completeAuthentication: async () => {},
    cancelAuthentication: async () => {},
    signOut: async () => {},
  });
  const deps = {
    store: { bots: [], tasks: () => [] },
    cfg: { instances: { a: { driver: "fake" } } } as unknown as AppConfig,
    registry,
    sessions: { isLive: () => true },
    providerAuthSessions: new ProviderAuthSessions(),
    hostedModels: false,
    providerConfigBusy: { get: () => false, set: () => {} },
    providerInstancesChanging: new Set<string>(),
    describeInstances: () => registry.describe({ reuse: { ms: ENGINE_LIST_REUSE_MS, changed: () => {} } }),
    threadBusy: () => false,
    botForThread: () => null,
    activeGroupTurnForBot: () => null,
    visibleFor: () => ({ bot: () => true, thread: () => true }),
    ...extra,
  } as unknown as InstanceRouteDeps;
  const routes = [createInstanceRoutes(deps)];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes(routes, {
      req, res, url, path: url.pathname, method: req.method ?? "GET",
      auth, json, readBody,
    });
    if (!handled) json(res, 404, { from: "inline routes" });
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${base}${path}`, {
      method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    expect(response.status, `${method} ${path}`).toBe(200);
    return response.json() as Promise<any>;
  };
  const probesAfterList = async () => {
    await call("GET", "/api/instances");
    return fake.probes.length;
  };
  return { sign, call, probesAfterList, base, fake, registry };
}

describe("engine sign-in routes", () => {
  it("refuses a sign-in with 401 when the browser session ended while the engine worked, and nothing takes its result", async () => {
    let live = true;
    const session = { kind: "session", session: { id: "s1" }, via: "cookie", scopes: ["admin"] } as unknown as RequestAuth;
    const { base, registry } = await serve({ sessions: { isLive: () => live } } as unknown as Partial<InstanceRouteDeps>, session);
    const accepted: (string | null)[] = [];
    let cancels = 0;
    const callbacks: string[] = [];
    let release!: () => void;
    Object.assign(registry.get("a")!, {
      startAuthentication: async () => {
        await new Promise<void>((resolve) => { release = resolve; });
        return { phase: "succeeded", flowId: null, authorizationUrl: null, expiresAt: null };
      },
      cancelAuthentication: async () => { cancels += 1; },
      completeAuthentication: async (flowId: string) => { callbacks.push(flowId); },
      authenticationAccepted: (flowId: string | null) => { accepted.push(flowId); return "accepted"; },
    });
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const starting = post("/api/instances/a/auth/start", {});
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    live = false;
    release();
    const refused = await starting;
    expect(refused.status).toBe(401);
    expect(cancels).toBe(1);
    expect(accepted).toEqual([]);

    // The same session while it is live takes the result once.
    live = true;
    release = undefined as never;
    const taking = post("/api/instances/a/auth/start", {});
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    release();
    expect((await taking).status).toBe(200);
    expect(accepted).toEqual([null]);

    // A pasted code that arrives after the session ended is refused too, and never reaches the engine.
    let flow = 3;
    Object.assign(registry.get("a")!, {
      startAuthentication: async () => ({ phase: "waiting", flowId: `flow-${flow}`, authorizationUrl: "https://example.test/sign-in", expiresAt: null }),
    });
    expect((await post("/api/instances/a/auth/start", {})).status).toBe(200);
    live = false;
    expect((await post("/api/instances/a/auth/complete", { flowId: "flow-3", code: "pasted-code" })).status).toBe(401);
    expect(callbacks).toEqual([]);
    expect(cancels).toBe(2);
    expect(accepted).toEqual([null]);

    // The same while the session is live: the engine gets the code once and its result counts.
    live = true;
    flow = 4;
    expect((await post("/api/instances/a/auth/start", {})).status).toBe(200);
    expect((await post("/api/instances/a/auth/complete", { flowId: "flow-4", code: "pasted-code" })).status).toBe(200);
    expect(callbacks).toEqual(["flow-4"]);
    expect(cancels).toBe(2);
    expect(accepted).toEqual([null, "flow-4"]);
  });

  it("probe the engine again after a sign-in that finished at once, a device sign-in, a pasted code or a sign-out", async () => {
    const { sign, call, probesAfterList } = await serve();
    expect(await probesAfterList()).toBe(1);
    expect(await probesAfterList()).toBe(1);

    // Still waiting: nothing changed yet.
    expect((await call("POST", "/api/instances/a/auth/start", {})).auth).toMatchObject({ phase: "waiting" });
    expect((await call("GET", "/api/instances/a/auth/status?flowId=flow-1")).auth).toMatchObject({ phase: "waiting" });
    expect(await probesAfterList()).toBe(1);

    sign.status.phase = "succeeded";
    expect((await call("GET", "/api/instances/a/auth/status?flowId=flow-1")).auth).toMatchObject({ phase: "succeeded" });
    expect(await probesAfterList()).toBe(2);

    sign.start.flowId = "flow-2";
    await call("POST", "/api/instances/a/auth/start", {});
    expect(await probesAfterList()).toBe(2);
    await call("POST", "/api/instances/a/auth/complete", { flowId: "flow-2", code: "pasted-code" });
    expect(await probesAfterList()).toBe(3);

    sign.start.phase = "succeeded";
    expect((await call("POST", "/api/instances/a/auth/start", {})).auth).toMatchObject({ phase: "succeeded" });
    expect(await probesAfterList()).toBe(4);

    await call("POST", "/api/instances/a/auth/sign-out", {});
    expect(await probesAfterList()).toBe(5);
  });
});

describe("the engine list", () => {
  it("answers again from the last status read, and reads every engine again when asked for fresh", async () => {
    const { call, probesAfterList, fake } = await serve();
    expect(await probesAfterList()).toBe(1);
    expect(await probesAfterList()).toBe(1);
    await call("GET", "/api/instances?fresh=1");
    expect(fake.probes).toHaveLength(2);
    expect(await probesAfterList()).toBe(2);
  });
});

describe("the AI list", () => {
  it("sends a hidden AI in its own list and keeps it out of the visible one", async () => {
    let reads = 0;
    const { call } = await serve({
      describeInstances: async () => { reads += 1; return [{ instanceId: "codex" }]; },
      describeInstanceLists: async () => { reads += 1; return { instances: [{ instanceId: "codex" }], hidden: [{ instanceId: "claude" }] }; },
    });
    const answer = await call("GET", "/api/instances") as { instances: Array<{ instanceId: string }>; hidden: Array<{ instanceId: string }> };
    expect(answer.instances.map((instance) => instance.instanceId)).toEqual(["codex"]);
    expect(answer.hidden.map((instance) => instance.instanceId)).toEqual(["claude"]);
    expect(reads).toBe(1);
  });
  it("sends no hidden list on a hosted server", async () => {
    const { call } = await serve({
      hostedModels: true, describeInstances: async () => [{ instanceId: "codex" }],
      describeInstanceLists: async () => ({ instances: [{ instanceId: "codex" }], hidden: [{ instanceId: "claude" }] }),
    });
    expect(await call("GET", "/api/instances")).toEqual({ instances: [{ instanceId: "codex" }], hidden: [] });
  });
});

describe("whether the server can start a bot", () => {
  it("counts the engines that are available and names none of them", async () => {
    const { call } = await serve({
      describeInstances: async () => [
        { instanceId: "claude", snapshot: { state: "available" } },
        { instanceId: "codex", snapshot: { state: "needs-login" } },
        { instanceId: "custom-1", snapshot: { state: "available" } },
        { instanceId: "broken" },
      ],
    });
    expect(await call("GET", "/api/health/engines")).toEqual({ app: "seira", legacyApp: "openmausbot", engines: 2 });
    const none = await serve({ describeInstances: async () => [{ instanceId: "codex", snapshot: { state: "unavailable" } }] });
    expect(await none.call("GET", "/api/health/engines")).toEqual({ app: "seira", legacyApp: "openmausbot", engines: 0 });
  });
});

describe("an engine's check", () => {
  it("goes through the server's tested-AI record, so the welcome's test also settles the new-bot default", async () => {
    const asked: string[] = [];
    const { call } = await serve({ checkInstance: async (instance) => { asked.push(instance.instanceId); return { ok: false, error: "no answer" }; } });
    expect(await call("POST", "/api/instances/a/check", {})).toEqual({ ok: false, error: "no answer" });
    expect(asked).toEqual(["a"]);
  });
});

describe("installing an engine's own build from Settings", () => {
  async function serveInstall(options: { useCli?: string; busy?: boolean }) {
    const persisted: Array<{ instanceId: string; instances: unknown }> = [];
    const deps = {
      store: { bots: [], tasks: () => [] },
      cfg: { instances: { opencode: { driver: "opencodeGo" } } } as unknown as AppConfig,
      registry: {
        installRuntime: async () => options.useCli ? { useCli: options.useCli } : true,
        get: () => null,
        forgetSnapshots: () => {},
        refreshModels: async () => true,
        cliTarget: () => null,
      },
      sessions: { isLive: () => true },
      providerAuthSessions: new ProviderAuthSessions(),
      hostedModels: false,
      providerConfigBusy: { get: () => options.busy === true, set: () => {} },
      providerInstancesChanging: new Set<string>(),
      describeInstances: async () => [],
      persistProviderInstance: async (instanceId: string, instances: unknown) => { persisted.push({ instanceId, instances }); },
      threadBusy: () => false,
      botForThread: () => null,
      activeGroupTurnForBot: () => null,
    } as unknown as InstanceRouteDeps;
    const routes = [createInstanceRoutes(deps)];
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      await dispatchRoutes(routes, { req, res, url, path: url.pathname, method: req.method ?? "GET", auth: { kind: "loopback", scopes: ["admin"] }, json, readBody });
    });
    servers.push(server);
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/instances/opencode/install`, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    });
    return { status: response.status, body: await response.json() as Record<string, unknown>, persisted };
  }

  it("points the engine at the app's own copy, as Set CLI would, and says so", async () => {
    const appCopy = "/data/tools/standalone/opencode/bin/opencode";
    const { status, body, persisted } = await serveInstall({ useCli: appCopy });
    expect(status).toBe(200);
    expect(body.usingAppCopy).toBe(true);
    expect(persisted).toEqual([{ instanceId: "opencode", instances: { opencode: { driver: "opencodeGo", config: { cli: appCopy } } } }]);
  });

  it("changes nothing while provider settings are being saved", async () => {
    const { body, persisted } = await serveInstall({ useCli: "/data/tools/standalone/opencode/bin/opencode", busy: true });
    expect(body.usingAppCopy).toBeUndefined();
    expect(persisted).toEqual([]);
  });

  it("changes nothing when the CLI already starts", async () => {
    const { body, persisted } = await serveInstall({});
    expect(body.usingAppCopy).toBeUndefined();
    expect(persisted).toEqual([]);
  });
});

describe("an added server's model IDs", () => {
  it("replaces the list, goes back to detecting models with an empty list, and refuses other servers", async () => {
    const persisted: Array<Record<string, { driver: string; config?: Record<string, unknown> }>> = [];
    const cfg = { instances: {
      a: { driver: "fake" },
      openaiCompat: { driver: "openai-compat", config: { url: "http://127.0.0.1:11434/v1" } },
      "openai-compat-1": { driver: "openai-compat", config: { url: "https://api.example.com/v1", key: "k", managedModels: ["glm-4.6"] } },
    } };
    const { call, base } = await serve({
      cfg: cfg as unknown as AppConfig,
      persistProviderInstance: async (_id: string, instances: typeof persisted[number]) => {
        persisted.push(structuredClone(instances));
        (cfg as { instances: unknown }).instances = instances;
      },
    });
    await call("PATCH", "/api/instances/openai-compat-1", { models: ["glm-5", " qwen3 ", "glm-5"] });
    expect(persisted.at(-1)!["openai-compat-1"]!.config).toEqual({ url: "https://api.example.com/v1", key: "k", managedModels: ["glm-5", "qwen3"] });
    await call("PATCH", "/api/instances/openai-compat-1", { models: [] });
    expect(persisted.at(-1)!["openai-compat-1"]!.config).toEqual({ url: "https://api.example.com/v1", key: "k" });
    const status = async (id: string, body: unknown) => (await fetch(`${base}/api/instances/${id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    })).status;
    expect(await status("openaiCompat", { models: ["m"] })).toBe(400);
    expect(await status("a", { models: ["m"] })).toBe(400);
    for (const bad of [[""], ["x".repeat(201)], "glm-5", Array.from({ length: 65 }, (_, i) => `m${i}`)]) {
      expect(await status("openai-compat-1", { models: bad })).toBe(400);
    }
    expect(persisted).toHaveLength(2);
  });

  it("refuses to drop the default model from the list, and allows going back to detecting models", async () => {
    const persisted: unknown[] = [];
    const cfg = {
      defaultModelSelection: { instanceId: "openai-compat-1", model: "glm-4.6" },
      instances: { "openai-compat-1": { driver: "openai-compat", config: { url: "https://api.example.com/v1", key: "k", managedModels: ["glm-4.6"] } } },
    };
    const { base } = await serve({
      cfg: cfg as unknown as AppConfig,
      persistProviderInstance: async (_id: string, instances: unknown) => { persisted.push(structuredClone(instances)); },
    });
    const patch = (models: string[]) => fetch(`${base}/api/instances/openai-compat-1`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ models }),
    });
    const refused = await patch(["glm-5"]);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ errorKey: "serverError.instance.defaultModelRemoved", errorParams: { model: "glm-4.6" } });
    expect(persisted).toHaveLength(0);
    expect((await patch(["glm-5", "glm-4.6"])).status).toBe(200);
    expect((await patch([])).status).toBe(200);
    expect(persisted).toHaveLength(2);
  });

  it("lists the IDs entered for an added server so they can be edited", async () => {
    const cfg = { instances: { "openai-compat-1": { driver: "openai-compat", config: { url: "https://api.example.com/v1", key: "k", managedModels: ["glm-4.6", "glm-5"] } } } };
    const { base } = await serve({
      cfg: cfg as unknown as AppConfig,
      describeInstances: async () => [{ instanceId: "openai-compat-1", driverKind: "openai-compat" }, { instanceId: "a", driverKind: "fake" }],
    });
    const body = await (await fetch(`${base}/api/instances`)).json() as { instances: Array<Record<string, unknown>> };
    expect(body.instances).toEqual([
      { instanceId: "openai-compat-1", driverKind: "openai-compat", url: "https://api.example.com/v1", managedModels: ["glm-4.6", "glm-5"] },
      { instanceId: "a", driverKind: "fake" },
    ]);
  });
});

describe("a server's reply wait", () => {
  it("saves minutes for an OpenAI-compatible server, clears them with null, and refuses other engines or bad values", async () => {
    const persisted: Array<Record<string, { driver: string; config?: Record<string, unknown> }>> = [];
    const cfg = { instances: { a: { driver: "fake" }, "openai-compat-1": { driver: "openai-compat", config: { url: "http://127.0.0.1:11434/v1", key: "k" } } } };
    const { call, base } = await serve({
      cfg: cfg as unknown as AppConfig,
      persistProviderInstance: async (_id: string, instances: typeof persisted[number]) => {
        persisted.push(structuredClone(instances));
        (cfg as { instances: unknown }).instances = instances;
      },
    });
    await call("PATCH", "/api/instances/openai-compat-1", { replyWaitMinutes: 20 });
    expect(persisted.at(-1)!["openai-compat-1"]!.config).toEqual({ url: "http://127.0.0.1:11434/v1", key: "k", replyWaitMinutes: 20 });
    await call("PATCH", "/api/instances/openai-compat-1", { replyWaitMinutes: null });
    expect(persisted.at(-1)!["openai-compat-1"]!.config).toEqual({ url: "http://127.0.0.1:11434/v1", key: "k" });
    const status = async (id: string, body: unknown) => (await fetch(`${base}/api/instances/${id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    })).status;
    expect(await status("a", { replyWaitMinutes: 20 })).toBe(400);
    for (const bad of [0, 61, 2.5, "10"]) expect(await status("openai-compat-1", { replyWaitMinutes: bad })).toBe(400);
    expect(persisted).toHaveLength(2);
  });

  it("saves minutes for the built-in OpenAI-compatible server, such as a local Ollama set by its base URL", async () => {
    const persisted: Array<Record<string, { driver: string; config?: Record<string, unknown> }>> = [];
    const cfg = { openaiCompat: { url: "http://127.0.0.1:11434/v1" } };
    const { call } = await serve({
      cfg: cfg as unknown as AppConfig,
      persistProviderInstance: async (_id: string, instances: typeof persisted[number]) => {
        persisted.push(structuredClone(instances));
        (cfg as { instances?: unknown }).instances = instances;
      },
    });
    await call("PATCH", "/api/instances/openaiCompat", { replyWaitMinutes: 30 });
    expect(persisted.at(-1)!.openaiCompat).toEqual({ driver: "openai-compat", config: { replyWaitMinutes: 30 } });
    expect(instanceConfigs(cfg as unknown as AppConfig).openaiCompat!.config).toMatchObject({ url: "http://127.0.0.1:11434/v1", replyWaitMinutes: 30 });
  });
});

describe("hiding a provider", () => {
  it("hides a built-in provider, lists it apart, refuses while a bot uses it, and unhides", async () => {
    const persisted: Array<Record<string, { driver: string; hidden?: boolean }>> = [];
    const cfg = { instances: { a: { driver: "fake" }, hermes: { driver: "fake", displayName: "Hermes" } } };
    const bots = [{ id: "pen", modelSelection: { instanceId: "a", model: "m" } }];
    const { call, base } = await serve({
      cfg: cfg as unknown as AppConfig,
      store: { bots, tasks: () => [] } as never,
      persistProviderInstance: async (_id: string, instances: typeof persisted[number]) => {
        persisted.push(structuredClone(instances));
        (cfg as { instances: unknown }).instances = instances;
      },
    });
    const status = async (id: string, body: unknown) => (await fetch(`${base}/api/instances/${id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    })).status;
    expect(await status("a", { hidden: true })).toBe(409);
    await call("PATCH", "/api/instances/hermes", { hidden: true });
    expect(persisted.at(-1)!.hermes).toMatchObject({ driver: "fake", hidden: true });
    expect((await call("GET", "/api/instances/hidden")).instances).toEqual([{ instanceId: "hermes", driverKind: "fake", displayName: "Hermes" }]);
    await call("PATCH", "/api/instances/hermes", { hidden: false });
    expect(persisted.at(-1)!.hermes).not.toHaveProperty("hidden");
    expect((await call("GET", "/api/instances/hidden")).instances).toEqual([]);
  });

  describe("a provider that is still in use", () => {
    const setup = (bots: unknown[], tasks: Record<string, unknown[]> = {}, extra: Partial<InstanceRouteDeps> = {}, auth?: RequestAuth) => {
      const cfg = { instances: { a: { driver: "fake" }, b: { driver: "fake" } }, defaultModelSelection: { instanceId: "b", model: "m" } };
      const persisted: Array<Record<string, { hidden?: boolean }>> = [];
      return serve({
        cfg: cfg as unknown as AppConfig,
        store: { bots, tasks: (id: string) => tasks[id] ?? [] } as never,
        persistProviderInstance: async (_id: string, instances: typeof persisted[number]) => { persisted.push(structuredClone(instances)); (cfg as { instances: unknown }).instances = instances; },
        ...extra,
      }, auth).then((served) => ({ ...served, persisted }));
    };
    const patch = async (served: { base: string }, body: unknown) => {
      const reply = await fetch(`${served.base}/api/instances/a`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: reply.status, body: await reply.json() as any };
    };
    const onB = { instanceId: "b", model: "m" };
    const onA = { instanceId: "a", model: "m" };

    it("names a backup model and a conversation when it refuses to hide", async () => {
      const served = await setup(
        [{ id: "robin", name: "Robin", modelSelection: onB, fallback: [onA] }, { id: "pen", name: "Pen", modelSelection: onB }],
        { pen: [{ threadId: "t1", title: "Weekly sales", modelSelection: onA }] },
      );
      const reply = await patch(served, { hidden: true });
      expect(reply.status).toBe(409);
      expect(reply.body.errorKey).toBe("serverError.instance.hideBlocked");
      expect(reply.body.uses).toEqual([
        { kind: "backup", botId: "robin", botName: "Robin" },
        { kind: "conversation", botId: "pen", botName: "Pen", threadId: "t1", title: "Weekly sales" },
      ]);
      expect(served.persisted).toEqual([]);
    });

    it("tells a viewer who cannot see a bot only how many uses they cannot open", async () => {
      const served = await setup(
        [{ id: "robin", name: "Robin", modelSelection: onA }, { id: "secret", name: "Hidden Bot", modelSelection: onB }],
        { secret: [{ threadId: "thread-secret", title: "Private plan", modelSelection: onA }], robin: [{ threadId: "t9", title: "Mine", modelSelection: onA }] },
        { visibleFor: () => ({ bot: (id: string) => id === "robin", thread: (id: string) => id === "t9" }) },
      );
      const reply = await patch(served, { hidden: true });
      expect(reply.status).toBe(409);
      expect(reply.body.uses).toEqual([
        { kind: "bot", botId: "robin", botName: "Robin" },
        { kind: "conversation", botId: "robin", botName: "Robin", threadId: "t9", title: "Mine" },
        { kind: "other", count: 1 },
      ]);
      const text = JSON.stringify(reply.body);
      for (const secret of ["Hidden Bot", "Private plan", "thread-secret", "\"secret\""]) expect(text).not.toContain(secret);
    });

    it("names the default model", async () => {
      const cfg = { instances: { a: { driver: "fake" } }, defaultModelSelection: onA };
      const served = await serve({ cfg: cfg as unknown as AppConfig, store: { bots: [], tasks: () => [] } as never });
      const reply = await fetch(`${served.base}/api/instances/a`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ hidden: true }) });
      expect((await reply.json() as any).uses).toEqual([{ kind: "default" }]);
    });

    it("hides with force and leaves bots and conversations alone", async () => {
      const bot = { id: "pen", name: "Pen", modelSelection: onA, fallback: [onA] };
      const served = await setup([bot], { pen: [{ threadId: "t1", title: "x", modelSelection: onA }] }, {
        describeInstanceLists: async () => ({ instances: [{ instanceId: "b" }], hidden: [{ instanceId: "a" }] }),
      });
      const reply = await patch(served, { hidden: true, force: true });
      expect(reply.status).toBe(200);
      expect(reply.body).toMatchObject({ instances: [{ instanceId: "b" }], hidden: [{ instanceId: "a" }] });
      expect(served.persisted.at(-1)!.a).toMatchObject({ hidden: true });
      expect(bot.modelSelection).toEqual(onA);
    });

    it("refuses force from someone who is not an admin", async () => {
      const served = await setup([{ id: "pen", name: "Pen", modelSelection: onA }], {}, {}, { kind: "loopback", scopes: ["client"], trust: "service" } as RequestAuth);
      const reply = await patch(served, { hidden: true, force: true });
      expect(reply.status).toBe(403);
      expect(served.persisted).toEqual([]);
    });

    it("keeps a provider that a bot is working on, also with force, and names the bot", async () => {
      const served = await setup([{ id: "pen", name: "Pen", modelSelection: onA, busy: true }], {}, { activeGroupTurnForBot: () => null });
      for (const body of [{ hidden: true }, { hidden: true, force: true }]) {
        const reply = await patch(served, body);
        expect(reply.status).toBe(409);
        expect(reply.body.uses).toContainEqual({ kind: "running", botId: "pen", botName: "Pen" });
      }
      expect(served.persisted).toEqual([]);
    });

    it("names the uses when it refuses to remove an added account", async () => {
      const cfg = { instances: { "chatgpt-2": { driver: "codex" } }, defaultModelSelection: { instanceId: "chatgpt-2", model: "m" } };
      const served = await serve({ cfg: cfg as unknown as AppConfig, store: { bots: [{ id: "pen", name: "Pen", modelSelection: { instanceId: "chatgpt-2", model: "m" } }], tasks: () => [] } as never });
      const reply = await fetch(`${served.base}/api/instances/chatgpt-2`, { method: "DELETE" });
      expect(reply.status).toBe(409);
      const body = await reply.json() as any;
      expect(body.errorKey).toBe("serverError.instance.removeBlocked");
      expect(body.uses).toEqual([{ kind: "default" }, { kind: "bot", botId: "pen", botName: "Pen" }]);
    });
  });

  describe("a provider the new-bot default points at", () => {
    const setup = (move: (instanceId: string, cfg: { defaultModelSelection: unknown }) => Promise<unknown>, bots: unknown[] = []) => {
      const cfg = { instances: { a: { driver: "fake" }, b: { driver: "fake" } }, defaultModelSelection: { instanceId: "a", model: "m" } };
      const persisted: Array<Record<string, { hidden?: boolean }>> = [];
      return serve({
        cfg: cfg as unknown as AppConfig,
        store: { bots, tasks: () => [] } as never,
        persistProviderInstance: async (_id: string, instances: typeof persisted[number]) => { persisted.push(structuredClone(instances)); (cfg as { instances: unknown }).instances = instances; },
        moveNewBotModelOff: (instanceId: string) => move(instanceId, cfg) as Promise<null>,
      }).then((served) => ({ ...served, cfg, persisted }));
    };

    it("moves the default to another provider before it hides", async () => {
      const calls: string[] = [];
      const served = await setup(async (instanceId, cfg) => {
        calls.push(instanceId);
        cfg.defaultModelSelection = { instanceId: "b", model: "m" };
        return { instanceId: "b", model: "m" };
      });
      await served.call("PATCH", "/api/instances/a", { hidden: true });
      expect(calls).toEqual(["a"]);
      expect(served.persisted.at(-1)!.a).toMatchObject({ hidden: true });
    });

    it("still refuses to hide it when nothing can take the default", async () => {
      const served = await setup(async () => null);
      const reply = await fetch(`${served.base}/api/instances/a`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ hidden: true }) });
      expect(reply.status).toBe(409);
      expect(served.persisted).toEqual([]);
    });

    it("keeps the default where it is when a bot still uses the provider", async () => {
      const calls: string[] = [];
      const served = await setup(async (instanceId) => { calls.push(instanceId); return null; }, [{ id: "pen", modelSelection: { instanceId: "a", model: "m" } }]);
      const reply = await fetch(`${served.base}/api/instances/a`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ hidden: true }) });
      expect(reply.status).toBe(409);
      expect(calls).toEqual([]);
      expect(served.cfg.defaultModelSelection).toEqual({ instanceId: "a", model: "m" });
    });

    it("leaves the default alone when it points at another provider", async () => {
      const calls: string[] = [];
      const served = await setup(async (instanceId) => { calls.push(instanceId); return null; });
      await served.call("PATCH", "/api/instances/b", { hidden: true });
      expect(calls).toEqual([]);
    });
  });

  it("lists a hidden provider with the mark it shows when shown", async () => {
    const cfg = { instances: { openai: { driver: "openai-compat", displayName: "OpenAI", hidden: true, config: { url: "https://api.openai.com/v1" } } } };
    const { call } = await serve({ cfg: cfg as unknown as AppConfig });
    expect((await call("GET", "/api/instances/hidden")).instances).toEqual([
      { instanceId: "openai", driverKind: "openai-compat", displayName: "OpenAI", icon: { kind: "preset", preset: "openai" } },
    ]);
  });
});


describe("looking for Ollama", () => {
  it("answers what one address said, and refuses an address that is not one", async () => {
    const ollama = createServer((request, response) => {
      response.setHeader("content-type", "application/json");
      if (request.url === "/api/tags") return response.end(JSON.stringify({ models: [{ name: "qwen3:4b", size: 2_500_000_000, details: { parameter_size: "4.0B" } }] }));
      if (request.url === "/api/version") return response.end(JSON.stringify({ version: "0.12.6" }));
      response.statusCode = 404;
      response.end("{}");
    });
    servers.push(ollama);
    await new Promise<void>((ready) => ollama.listen(0, "127.0.0.1", ready));
    const address = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
    const { call, base } = await serve();
    expect(await call("GET", `/api/instances/ollama?url=${encodeURIComponent(`${address}/v1`)}`)).toEqual({
      status: { state: "ready", url: address, version: "0.12.6", models: [{ name: "qwen3:4b", bytes: 2_500_000_000, parameters: "4.0B" }] },
    });
    const refused = await fetch(`${base}/api/instances/ollama?url=${encodeURIComponent("ftp://127.0.0.1:11434")}`);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: "Enter an http or https address, such as http://127.0.0.1:11434." });
  });

  it("is only for the owner: a shared server's bot shell or a hosted workspace can't make this server ask an address", async () => {
    const shell = await serve({}, { kind: "loopback", scopes: ["admin"], trust: "service" });
    expect((await fetch(`${shell.base}/api/instances/ollama?url=${encodeURIComponent("http://127.0.0.1:9")}`)).status).toBe(403);
    const hosted = await serve({ hostedModels: true });
    expect((await fetch(`${hosted.base}/api/instances/ollama`)).status).toBe(403);
  });
});
