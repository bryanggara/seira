import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { acquireDataDirLease, acquireDataDirLeaseOrExit, releaseOnceAtExit, runningServerLine } from "./data-dir-lease.ts";

const MODULE_URL = pathToFileURL(join(process.cwd(), "server", "data-dir-lease.ts")).href;
const DATA_DIR_MODULE_URL = pathToFileURL(join(process.cwd(), "server", "data-dir.ts")).href;
const STARTUP_MODULE_URL = pathToFileURL(join(process.cwd(), "server", "data-dir-startup.ts")).href;
const dirs: string[] = [];

function tempDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "seira-data-dir-lease-"));
  dirs.push(dir);
  return dir;
}

function leaseWorker(source: string, env: NodeJS.ProcessEnv = process.env) {
  const child = spawn(process.execPath, [
    "--no-warnings",
    "--experimental-strip-types",
    "--input-type=module",
    "--eval",
    source,
  ], { stdio: ["pipe", "pipe", "pipe"], env });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => (stderr += chunk));
  return {
    child,
    lines: createInterface({ input: child.stdout })[Symbol.asyncIterator](),
    exited: once(child, "exit"),
    stderr: () => stderr,
  };
}

async function workerLine(worker: ReturnType<typeof leaseWorker>): Promise<string> {
  const line = await worker.lines.next();
  if (line.done) throw new Error(`lease worker exited before replying: ${worker.stderr()}`);
  return line.value;
}

async function expectCleanExit(worker: ReturnType<typeof leaseWorker>): Promise<void> {
  const [code, signal] = await worker.exited;
  expect({ code, signal, stderr: worker.stderr() }).toEqual({ code: 0, signal: null, stderr: "" });
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("Seira data-directory lease", () => {
  it("holds one directory until its matching handle releases it", () => {
    const dir = tempDataDir();
    const lease = acquireDataDirLease(dir);
    const stored = JSON.parse(readFileSync(join(dir, "seira-server.lease"), "utf8"));

    // boot/uptime identify which boot wrote the record, so a pid recycled
    // across a restart cannot be mistaken for a live owner, and ns/start which
    // pid namespace and process, so a container's reused pid cannot either.
    // Each is null where the platform does not expose it.
    const { boot, ns, start, machine, ...rest } = stored;
    expect(rest).toEqual({
      version: 1,
      pid: process.pid,
      host: hostname(),
      token: expect.stringMatching(/^[0-9a-f-]{36}$/),
      createdAt: expect.any(Number),
      uptime: expect.any(Number),
    });
    expect(boot === null || (typeof boot === "string" && boot.length > 0)).toBe(true);
    expect(process.platform === "linux" ? /^[1-9]\d*$/.test(ns) && Number.isSafeInteger(start) : ns === null && start === null).toBe(true);
    // machine: a hashed id that survives a restart and a hostname change, null where unreadable.
    expect(machine === null || /^[0-9a-f]{32}$/.test(machine)).toBe(true);
    expect(Object.keys(stored).sort()).toEqual(
      ["boot", "createdAt", "host", "machine", "ns", "pid", "start", "token", "uptime", "version"],
    );
    expect(() => acquireDataDirLease(dir)).toThrow(/already using this data directory/i);

    expect(lease.release()).toBe(true);
    expect(lease.release()).toBe(false);
    const replacement = acquireDataDirLease(dir);
    expect(replacement.release()).toBe(true);
  });

  it("will not release a lease whose owner token changed", () => {
    const dir = tempDataDir();
    const path = join(dir, "seira-server.lease");
    const lease = acquireDataDirLease(dir);
    const original = JSON.parse(readFileSync(path, "utf8"));
    const replacement = { ...original, token: randomUUID() };
    unlinkSync(path);
    writeFileSync(path, `${JSON.stringify(replacement)}\n`, { mode: 0o600 });

    expect(() => lease.release()).toThrow(/will not release.*another process/i);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(replacement);
  });

  it("allows only one live child process to own a shared directory", async () => {
    const dir = tempDataDir();
    const holderSource = `
      const { acquireDataDirLease } = await import(${JSON.stringify(MODULE_URL)});
      const lease = acquireDataDirLease(${JSON.stringify(dir)});
      process.stdout.write("acquired\\n");
      process.stdin.once("data", () => {
        lease.release();
        process.stdout.write("released\\n");
      });
    `;
    const holder = leaseWorker(holderSource);
    try {
      expect(await workerLine(holder)).toBe("acquired");
      const contender = leaseWorker(`
        const { acquireDataDirLease } = await import(${JSON.stringify(MODULE_URL)});
        try {
          acquireDataDirLease(${JSON.stringify(dir)});
          process.stdout.write(JSON.stringify({ acquired: true }) + "\\n");
        } catch (error) {
          process.stdout.write(JSON.stringify({ error: String(error?.message ?? error) }) + "\\n");
        }
      `);
      const result = JSON.parse(await workerLine(contender));
      await expectCleanExit(contender);
      expect(result.error).toMatch(/already using this data directory.*process/i);

      holder.child.stdin.end("release\n");
      expect(await workerLine(holder)).toBe("released");
      await expectCleanExit(holder);
      const after = acquireDataDirLease(dir);
      expect(after.release()).toBe(true);
    } finally {
      if (holder.child.exitCode === null) holder.child.kill("SIGKILL");
    }
  });

  it("recovers the complete lease left by a crashed child", async () => {
    const dir = tempDataDir();
    const crashed = leaseWorker(`
      const { acquireDataDirLease } = await import(${JSON.stringify(MODULE_URL)});
      acquireDataDirLease(${JSON.stringify(dir)});
      process.stdout.write("acquired\\n");
      process.exit(0);
    `);
    expect(await workerLine(crashed)).toBe("acquired");
    await expectCleanExit(crashed);

    const recovered = acquireDataDirLease(dir);
    expect(recovered.ownerPid).toBe(process.pid);
    expect(recovered.release()).toBe(true);
  });

  it("fails closed on a corrupt owner record", () => {
    const dir = tempDataDir();
    const path = join(dir, "seira-server.lease");
    writeFileSync(path, "not-json\n", { mode: 0o600 });

    expect(() => acquireDataDirLease(dir)).toThrow(/lease is invalid.*refusing to start/i);
    expect(readFileSync(path, "utf8")).toBe("not-json\n");
  });

  it("releases once at exit, and a failed release is logged, never thrown", () => {
    let calls = 0;
    const release = releaseOnceAtExit({ release: () => { calls += 1; throw new Error("gone"); } });
    const logged: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { logged.push(args[0]); };
    try {
      expect(() => release()).not.toThrow();
      release();
    } finally {
      console.error = original;
    }
    expect(calls).toBe(1);
    expect(logged).toEqual(["[data-directory] lease release failed: gone"]);
  });
});

describe("a second start while a live Seira holds the data folder", () => {
  const PLAIN = "Seira is already running with this data. It may still be starting. Wait a minute, or stop it, then start again.";

  it("names the live holder in plain words and nothing when the folder is free", () => {
    const dir = tempDataDir();
    expect(runningServerLine(dir)).toBeNull();
    const lease = acquireDataDirLease(dir);
    expect(runningServerLine(dir)).toBe(PLAIN);
    lease.release();
    expect(runningServerLine(dir)).toBeNull();
  });

  it("exits with one plain line instead of a stack trace and keeps the live holder's lease", () => {
    const dir = tempDataDir();
    const holder = acquireDataDirLease(dir);
    const printed: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((line: unknown) => { printed.push(String(line)); });
    const exit = vi.fn((code: number): never => { throw new Error(`exit ${code}`); });
    try {
      expect(() => acquireDataDirLeaseOrExit(dir, {}, exit)).toThrow("exit 1");
    } finally {
      spy.mockRestore();
    }
    expect(printed).toEqual([PLAIN]);
    expect(runningServerLine(dir)).toBe(PLAIN);
    holder.release();
  });

  it("takes the lease when no live Seira holds the folder", () => {
    const dir = tempDataDir();
    const lease = acquireDataDirLeaseOrExit(dir, {}, () => { throw new Error("must not exit"); });
    expect(lease.ownerPid).toBe(process.pid);
    lease.release();
  });
});

describe("startup when the data directory cannot be written", () => {
  it("reports a full disk before the data directory has been created", async () => {
    const dir = tempDataDir();
    const worker = leaseWorker(`
      const { prepareDataDirOrExit } = await import(${JSON.stringify(MODULE_URL)});
      prepareDataDirOrExit(() => {
        throw Object.assign(new Error("cannot create " + ${JSON.stringify(dir)}), { code: "ENOSPC", path: ${JSON.stringify(dir)} });
      }, ${JSON.stringify(dir)});
    `);
    const [exitCode, signal] = await once(worker.child, "close");
    expect({ exitCode, signal }).toEqual({ exitCode: 1, signal: null });
    const stderr = worker.stderr().trimEnd();
    expect(stderr).toContain("disk holding its data directory is full (ENOSPC)");
    expect(stderr.split("\n")).toHaveLength(1);
    expect(stderr).not.toContain(dir);
  });

  it.each([
    ["ENOSPC", "disk holding its data directory is full (ENOSPC). Free up disk space"],
    ["EACCES", "lacks permission to write to its data directory (EACCES). Fix the directory permissions"],
    ["EPERM", "lacks permission to write to its data directory (EPERM). Fix the directory permissions"],
    ["EROFS", "data directory is on a read-only file system (EROFS). Point SEIRA_DATA_DIR to a writable location"],
    ["EIO", "Seira cannot prepare its data-directory lease."],
  ])("exits with one actionable line for %s or the original fallback", async (code, expected) => {
    const dir = tempDataDir();
    const sentinel = join(dir, "sentinel.json");
    writeFileSync(sentinel, "{}\n");
    const worker = leaseWorker(`
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      const write = fs.writeFileSync;
      fs.writeFileSync = (path, ...args) => {
        if (String(path).includes("seira-server.lease.candidate-")) {
          throw Object.assign(new Error("cannot write " + path), { code: ${JSON.stringify(code)} });
        }
        return write(path, ...args);
      };
      syncBuiltinESMExports();
      const { acquireDataDirLeaseOrExit } = await import(${JSON.stringify(MODULE_URL)});
      acquireDataDirLeaseOrExit(${JSON.stringify(dir)}, {});
    `);
    const [exitCode, signal] = await once(worker.child, "close");
    const stderr = worker.stderr().trimEnd();
    expect({ exitCode, signal }).toEqual({ exitCode: 1, signal: null });
    expect(stderr).toContain(expected);
    expect(stderr.split("\n")).toHaveLength(1);
    expect(stderr).not.toContain(dir);
    expect(readFileSync(sentinel, "utf8")).toBe("{}\n");
  });
});

describe("startup when the data directory path cannot be a folder", () => {
  const posixNonRoot = process.platform !== "win32" && process.getuid?.() !== 0;

  async function startWith(dataDir: string, prepare = `ensurePrivateDir(${JSON.stringify(dataDir)})`) {
    const worker = leaseWorker(`
      const { prepareDataDirOrExit } = await import(${JSON.stringify(MODULE_URL)});
      const { ensurePrivateDir } = await import(${JSON.stringify(DATA_DIR_MODULE_URL)});
      prepareDataDirOrExit(() => { ${prepare}; }, ${JSON.stringify(dataDir)});
    `);
    const [exitCode, signal] = await once(worker.child, "close");
    return { exitCode, signal, stderr: worker.stderr().trimEnd() };
  }

  function expectOneLine(started: Awaited<ReturnType<typeof startWith>>, path: string, cause: string): void {
    expect({ exitCode: started.exitCode, signal: started.signal }).toEqual({ exitCode: 1, signal: null });
    expect(started.stderr.split("\n")).toHaveLength(1);
    expect(started.stderr).toContain(JSON.stringify(path));
    expect(started.stderr).toContain(cause);
    expect(started.stderr).not.toMatch(/Error:|\bat \S+:\d+:\d+/);
  }

  it("names a regular file in place of the data directory and leaves it as it was", async () => {
    const file = join(tempDataDir(), "data-file");
    writeFileSync(file, "keep\n");
    expectOneLine(await startWith(file), file, `its data directory ${JSON.stringify(file)} is a file, not a folder (EEXIST)`);
    expect(readFileSync(file, "utf8")).toBe("keep\n");
  });

  it("keeps a line break in the path inside one quoted line", async () => {
    const dataDir = join(tempDataDir(), "data\nfolder");
    const started = await startWith(dataDir, `throw Object.assign(new Error("exists"), { code: "EEXIST", path: ${JSON.stringify(dataDir)} })`);
    expectOneLine(started, dataDir, "(EEXIST)");
  });

  it.each([
    ["EEXIST", "is a file, not a folder (EEXIST)"],
    ["ENOTDIR", "is a file, not a folder (ENOTDIR)"],
    ["ENOENT", "cannot be created, often because it is a broken symbolic link (ENOENT)"],
    ["EACCES", "(EACCES)"],
    ["EPERM", "(EPERM)"],
    ["EROFS", "is on a read-only file system (EROFS)"],
  ])("names a folder inside the data directory that fails with %s apart from the data directory", async (code, cause) => {
    const dataDir = join(tempDataDir(), "data");
    const inside = join(dataDir, "events");
    const started = await startWith(dataDir, `throw Object.assign(new Error("refused"), { code: ${JSON.stringify(code)}, path: ${JSON.stringify(inside)} })`);
    expectOneLine(started, inside, cause);
    expect(started.stderr).toContain(`${JSON.stringify(inside)} in its data directory ${JSON.stringify(dataDir)}`);
    expect(started.stderr).not.toContain(`its data directory ${JSON.stringify(inside)}`);
    expect(started.stderr).not.toContain(`its data directory path ${JSON.stringify(inside)}`);
  });

  it.skipIf(process.platform === "win32")("names a broken symbolic link and does not create its target", async () => {
    const dir = tempDataDir();
    const target = join(dir, "missing");
    const link = join(dir, "data");
    symlinkSync(target, link);
    expectOneLine(await startWith(link), link, "(ENOENT)");
    expect(readlinkSync(link)).toBe(target);
    expect(existsSync(target)).toBe(false);
  });

  it.skipIf(process.platform === "win32")("names a data directory below a file", async () => {
    const file = join(tempDataDir(), "file");
    writeFileSync(file, "keep\n");
    const dataDir = join(file, "data");
    expectOneLine(await startWith(dataDir), dataDir, "(ENOTDIR)");
    expect(readFileSync(file, "utf8")).toBe("keep\n");
  });

  it.skipIf(!posixNonRoot)("names a data directory whose parent cannot be written", async () => {
    const parent = join(tempDataDir(), "read-only");
    mkdirSync(parent);
    chmodSync(parent, 0o555);
    const dataDir = join(parent, "data");
    try {
      expectOneLine(await startWith(dataDir), dataDir, "lacks permission to write to its data directory");
      expect(existsSync(dataDir)).toBe(false);
      expect(statSync(parent).mode & 0o777).toBe(0o555);
    } finally {
      chmodSync(parent, 0o755);
    }
  });

  it.each(["EACCES", "EPERM", "EROFS"])("falls back to the configured path when %s carries none", async (code) => {
    const dataDir = join(tempDataDir(), "data");
    const started = await startWith(dataDir, `throw Object.assign(new Error("refused"), { code: ${JSON.stringify(code)} })`);
    expectOneLine(started, dataDir, `(${code})`);
  });

  it("still throws an error it does not recognise", async () => {
    const dataDir = join(tempDataDir(), "data");
    const started = await startWith(dataDir, `throw Object.assign(new Error("unexpected failure"), { code: "EIO", path: ${JSON.stringify(dataDir)} })`);
    expect(started.exitCode).toBe(1);
    expect(started.stderr).toContain("Error: unexpected failure");
  });

  it("names the folder inside the data directory that startup could not create", async () => {
    const home = tempDataDir();
    const dataDir = join(home, "existing-data");
    mkdirSync(dataDir, { mode: 0o700 });
    const events = join(dataDir, "events");
    writeFileSync(events, "keep\n");
    const worker = leaseWorker(`
      const { prepareStartupDataDir } = await import(${JSON.stringify(STARTUP_MODULE_URL)});
      prepareStartupDataDir();
    `, { ...process.env, HOME: home, USERPROFILE: home, SEIRA_DATA_DIR: dataDir });
    const [exitCode, signal] = await once(worker.child, "close");
    const started = { exitCode, signal, stderr: worker.stderr().trimEnd() };
    expectOneLine(started, events, `${JSON.stringify(events)} in its data directory ${JSON.stringify(dataDir)} is a file, not a folder (EEXIST)`);
    expect(readFileSync(events, "utf8")).toBe("keep\n");
  });
});
