import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// Spied, not replaced: only the call a test makes fail fails, every other call reaches the real filesystem.
vi.mock("node:fs", { spy: true });
vi.resetModules();
const fs = await import("node:fs");
const realFs = await vi.importActual<typeof import("node:fs")>("node:fs");
const { DATA_DIR } = await import("./config.ts");
const { json, readBody } = await import("./harness/http.ts");
const { GENERIC_PUBLIC_ERROR } = await import("./public-error.ts");
const { RegistrySaveError } = await import("./registry-save.ts");
const { requestFailure } = await import("./request-failure.ts");
const { createBotCreateRoutes } = await import("./routes/bots-create.ts");
const routeTable = await import("./routes/table.ts");
const { dispatchRoutes } = routeTable;
// Annotated: a destructured `unique symbol` widens to `symbol`, which a RouteHandler may not return.
const PASS: typeof routeTable.PASS = routeTable.PASS;
const { Store } = await import("./store.ts");
type BotCreateRouteDeps = import("./routes/bots-create.ts").BotCreateRouteDeps;
type RequestAuth = import("./request-auth.ts").RequestAuth;
type RouteHandler = import("./routes/table.ts").RouteHandler;
type ModelSelection = import("./contracts.ts").ModelSelection;

const sonnet: ModelSelection = { instanceId: "claude", model: "claude-sonnet-5" };
const servers: Server[] = [];

afterEach(async () => {
  vi.mocked(fs.renameSync).mockImplementation(realFs.renameSync);
  vi.mocked(fs.openSync).mockImplementation(realFs.openSync);
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

function fsError(code: string, syscall: string, path: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: failed, ${syscall} '${path}'`), { code, errno: -1, syscall, path });
}

async function botServer(extra: RouteHandler[] = []) {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  const store = new Store(() => sonnet);
  const deps = {
    store,
    cfg: {},
    presetStore: { resolve: () => null },
    orgInstallStatuses: () => new Map(),
    hostedWorkspace: false,
    hostedFullAccessRefusal: "",
    desktopManaged: false,
    maxWorkspaceBots: 100,
    paused: () => false,
    cloudOwnerKey: null,
    hostedModels: null,
    cloudRoutineAuthors: null,
    routines: () => null,
    storedAvatarExists: () => false,
    defaultSelection: async () => sonnet,
    checkedModelSelection: (raw: unknown) => ({ ok: true, selection: raw }),
    cloudOwnerSession: () => false,
    wireBot: (record: unknown) => record,
  } as unknown as BotCreateRouteDeps;
  const routes = [createBotCreateRoutes(deps), ...extra];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const method = req.method ?? "GET";
    const auth = { kind: "loopback", scopes: ["admin"] } as RequestAuth;
    try {
      if (!await dispatchRoutes(routes, { req, res, url, path: url.pathname, method, auth, json, readBody })) json(res, 404, {});
    } catch (e) {
      const failure = requestFailure(e, `${method} request`);
      json(res, failure.status, failure.body);
    }
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const send = async (path: string, init?: RequestInit) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, init);
    return { status: response.status, text: await response.text() };
  };
  const createBot = () => send("/api/bots", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Ada" }),
  });
  return { store, createBot, send };
}

function failBotsSave(code: string): string {
  const target = join(DATA_DIR, "bots.json");
  vi.mocked(fs.renameSync).mockImplementation((from, to) => {
    if (basename(String(to)) === "bots.json") throw fsError(code, "rename", target);
    realFs.renameSync(from, to);
  });
  return target;
}

/** The temp file writeFileAtomic opens to save bots.json cannot be opened; returns its path once tried. */
function failBotsTempOpen(code: string): () => string {
  let tmp = "";
  vi.mocked(fs.openSync).mockImplementation((path, flags, mode) => {
    if (/^bots\.json\..+\.tmp$/u.test(basename(String(path)))) {
      tmp = String(path);
      throw fsError(code, "open", tmp);
    }
    return realFs.openSync(path, flags, mode);
  });
  return () => tmp;
}

describe("a request whose save fails on the file system", () => {
  it.each([
    { errno: "ENOSPC", code: "disk_full" },
    { errno: "EDQUOT", code: "disk_full" },
    { errno: "EROFS", code: "data_dir_not_writable" },
    { errno: "EACCES", code: "data_dir_not_writable" },
    { errno: "EPERM", code: "data_dir_not_writable" },
  ])("answers $errno with the code $code, the generic text and no path", async ({ errno, code }) => {
    const { store, createBot } = await botServer();
    const bots = store.bots.length;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const target = failBotsSave(errno);
    const reply = await createBot();
    expect(reply.status).toBe(500);
    expect(JSON.parse(reply.text)).toEqual({ error: GENERIC_PUBLIC_ERROR, code });
    for (const leak of [DATA_DIR, target, "bots.json", errno, "rename"]) expect(reply.text).not.toContain(leak);
    expect(String(logged.mock.calls.flat().join("\n"))).toContain(errno);
    expect(store.bots).toHaveLength(bots);
  });

  it.each(["EACCES", "EROFS"])("answers a save whose temp file cannot be opened (%s) with data_dir_not_writable", async (errno) => {
    const { store, createBot } = await botServer();
    const bots = store.bots.length;
    vi.spyOn(console, "error").mockImplementation(() => {});
    const opened = failBotsTempOpen(errno);
    const reply = await createBot();
    expect(opened()).not.toBe("");
    expect({ status: reply.status, body: JSON.parse(reply.text) }).toEqual({
      status: 500, body: { error: GENERIC_PUBLIC_ERROR, code: "data_dir_not_writable" },
    });
    for (const leak of [DATA_DIR, opened(), "bots.json", errno]) expect(reply.text).not.toContain(leak);
    expect(store.bots).toHaveLength(bots);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("gives a read the file system refuses no code", async () => {
    const dir = fs.mkdtempSync(join(tmpdir(), "request-failure-"));
    const file = join(dir, "image.png");
    fs.writeFileSync(file, "x");
    fs.chmodSync(file, 0o000);
    try {
      // Node reports this read as the same `open` EACCES that a refused save's temp file gets.
      let refused: unknown;
      try {
        realFs.readFileSync(file);
      } catch (error) {
        refused = error;
      }
      expect(refused).toMatchObject({ code: "EACCES", syscall: "open" });
      const read: RouteHandler = async ({ path, res, json: reply }) => {
        if (path !== "/api/read") return PASS;
        reply(res, 200, { bytes: fs.readFileSync(file).length });
      };
      const { send } = await botServer([read]);
      vi.spyOn(console, "error").mockImplementation(() => {});
      const reply = await send("/api/read");
      expect({ status: reply.status, body: JSON.parse(reply.text) }).toEqual({ status: 500, body: { error: GENERIC_PUBLIC_ERROR } });
      expect(reply.text).not.toContain(dir);
    } finally {
      fs.chmodSync(file, 0o600);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps the generic reply without a code for a file-system error it does not name", async () => {
    const { createBot } = await botServer();
    vi.spyOn(console, "error").mockImplementation(() => {});
    failBotsSave("EIO");
    const reply = await createBot();
    expect({ status: reply.status, body: JSON.parse(reply.text) }).toEqual({ status: 500, body: { error: GENERIC_PUBLIC_ERROR } });
  });
});

describe("requestFailure", () => {
  const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

  it("finds the file-system error under a registry save that wraps it", () => {
    quiet();
    const wrapped = new RegistrySaveError("the bot", "bots.json", fsError("ENOSPC", "write", "/srv/data/bots.json.tmp"));
    expect(requestFailure(wrapped, "PATCH request")).toEqual({ status: 500, body: { error: GENERIC_PUBLIC_ERROR, code: "disk_full" } });
  });

  it("does not name a cause for an error that only carries the same code", () => {
    quiet();
    const notFs = Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
    const spawned = fsError("EACCES", "spawn /usr/local/bin/tool", "/usr/local/bin/tool");
    const signal = fsError("EPERM", "kill", "");
    for (const error of [notFs, spawned, signal, { code: "EROFS", syscall: "open" }]) {
      expect(requestFailure(error, "POST request").body).toEqual({ error: GENERIC_PUBLIC_ERROR });
    }
  });

  it("names a refused open or copy only when a save threw it, and a full disk from either", () => {
    quiet();
    for (const error of [fsError("EACCES", "open", "/srv/data/a.png"), fsError("EPERM", "copyfile", "/srv/data/a.png")]) {
      expect(requestFailure(error, "GET request").body).toEqual({ error: GENERIC_PUBLIC_ERROR });
    }
    for (const error of [fsError("ENOSPC", "open", "/srv/data/a.json"), fsError("EDQUOT", "copyfile", "/srv/data/a.json")]) {
      expect(requestFailure(error, "POST request").body).toEqual({ error: GENERIC_PUBLIC_ERROR, code: "disk_full" });
    }
  });

  it("keeps the status and the code an error already chose", () => {
    quiet();
    const busy = Object.assign(new Error("busy", { cause: fsError("ENOSPC", "write", "/srv/data/x") }), { status: 409, code: "guarded_busy" });
    expect(requestFailure(busy, "POST request")).toEqual({ status: 409, body: { error: GENERIC_PUBLIC_ERROR, code: "guarded_busy" } });
  });
});
