import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { rename, writeFile } from "node:fs/promises";
import { enginesBinDir, enginesPrefix, installNpmEngine, npmCopyVersion, oneNpmRunPer } from "./engine-install.ts";
import { commandPath, RecoveryPending, sweepNpmLeftovers, updateNpmEngineStaged } from "./engine-npm-update.ts";
import { resetPathCacheForTests } from "./env-path.ts";
import { removeTempDir } from "./testing/cleanup.ts";

// A stand-in npm that lays a global install out as npm does. FAKE_NPM_MODE: "broken" leaves a command that does not
// start (a platform package that was dropped); "pinned" one that fails only once moved into the live prefix; "enospc" removes the old package first, as npm does, then fails.
const FAKE_NPM = `#!/usr/bin/env node
const { appendFileSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_NPM_LOG, JSON.stringify(args) + '\\n');
appendFileSync(process.env.FAKE_NPM_ENV_LOG, JSON.stringify({ verb: args[0], mark: process.env.FAKE_MARK ?? null, secret: process.env.XAI_API_KEY ?? null, path: process.env.PATH }) + '\\n');
if (args[0] === 'view') { console.log(process.env.FAKE_NPM_LATEST); process.exit(0); }
const mode = process.env.FAKE_NPM_MODE || 'ok';
const prefix = realpathSync(args[args.indexOf('--prefix') + 1]);
const spec = args[args.length - 1];
const pkg = spec.slice(0, spec.lastIndexOf('@'));
const version = spec.slice(spec.lastIndexOf('@') + 1);
const dir = join(prefix, 'lib', 'node_modules', ...pkg.split('/'));
rmSync(dir, { recursive: true, force: true });
if (mode === 'enospc') { console.error('npm ERR! code ENOSPC\\nnpm ERR! nospc ENOSPC: no space left on device'); process.exit(1); }
const command = mode === 'othercmd' ? 'othercmd' : 'fakebin';
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: pkg, version, bin: { [command]: 'cli.js' } }));
const body = mode === 'broken' ? 'console.error("Error: Missing optional dependency"); process.exit(1);'
  : mode === 'pinned' ? 'if (!__dirname.startsWith(' + JSON.stringify(prefix) + ')) { console.error("Error: Cannot find module"); process.exit(1); } console.log(' + JSON.stringify(version) + ');' : 'console.log(' + JSON.stringify(version) + ');';
writeFileSync(join(dir, 'cli.js'), '#!/usr/bin/env node\\n' + body + '\\n', { mode: 0o755 });
mkdirSync(join(prefix, 'bin'), { recursive: true });
rmSync(join(prefix, 'bin', command), { force: true });
symlinkSync(join('..', 'lib', 'node_modules', ...pkg.split('/'), 'cli.js'), join(prefix, 'bin', command));
`;

describe.skipIf(process.platform === "win32")("an engine install that fails keeps the working copy", () => {
  let scratch = "";
  let base = "";
  let originalPath: string | undefined;

  beforeEach(async () => {
    scratch = mkdtempSync(join(tmpdir(), "seira-engine-safe-"));
    base = join(scratch, "data");
    const fakePath = join(scratch, "fake-path");
    mkdirSync(fakePath);
    writeFileSync(join(fakePath, "npm"), FAKE_NPM, { mode: 0o755 });
    chmodSync(join(fakePath, "npm"), 0o755);
    symlinkSync(process.execPath, join(fakePath, "node"));
    originalPath = process.env.PATH;
    process.env.PATH = `${fakePath}:/usr/bin:/bin`;
    process.env.FAKE_NPM_LOG = join(scratch, "npm.jsonl");
    writeFileSync(process.env.FAKE_NPM_LOG, "");
    process.env.FAKE_NPM_ENV_LOG = join(scratch, "npm-env.jsonl");
    writeFileSync(process.env.FAKE_NPM_ENV_LOG, "");
    delete process.env.FAKE_NPM_MODE;
    process.env.FAKE_NPM_LATEST = "2.0.0";
    resetPathCacheForTests();
    await installNpmEngine("fake-engine", { baseDir: base, cli: "fakebin", version: "1.0.0" });
  });
  afterEach(async () => {
    process.env.PATH = originalPath;
    delete process.env.FAKE_NPM_LOG;
    delete process.env.FAKE_NPM_ENV_LOG;
    delete process.env.FAKE_NPM_MODE;
    delete process.env.FAKE_NPM_LATEST;
    resetPathCacheForTests();
    await removeTempDir(scratch);
  });

  const installs = () => readFileSync(process.env.FAKE_NPM_LOG!, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as string[]).filter((args) => args[0] === "install");
  const oldCopyRuns = () => execFileSync(join(enginesBinDir(base), "fakebin"), ["--version"], { encoding: "utf8" }).trim();
  const leftovers = () => readdirSync(dirname(enginesPrefix(base))).filter((name) => name.startsWith(".npm-"));

  it("leaves the old command running when the new one does not start", async () => {
    process.env.FAKE_NPM_MODE = "broken";
    await expect(installNpmEngine("fake-engine", { baseDir: base, cli: "fakebin", version: "2.0.0" })).rejects.toThrow(/does not start[\s\S]*copy installed before \(1\.0\.0\) still starts/);
    expect(npmCopyVersion("fake-engine", base)).toBe("1.0.0");
    expect(oldCopyRuns()).toBe("1.0.0");
    expect(leftovers()).toEqual([]);
  });

  it("leaves the old command running when npm runs out of disk space", async () => {
    process.env.FAKE_NPM_MODE = "enospc";
    await expect(installNpmEngine("fake-engine", { baseDir: base, cli: "fakebin" })).rejects.toThrow(/ENOSPC/);
    expect(npmCopyVersion("fake-engine", base)).toBe("1.0.0");
    expect(oldCopyRuns()).toBe("1.0.0");
    expect(leftovers()).toEqual([]);
  });

  it("switches to the new copy when it starts, naming the newest version when none is asked for", async () => {
    await installNpmEngine("fake-engine", { baseDir: base, cli: "fakebin" });
    expect(installs().at(-1)).toContain("fake-engine@2.0.0");
    expect(oldCopyRuns()).toBe("2.0.0");
    expect(leftovers()).toEqual([]);
  });

  it("does not start an install when the disk is nearly full", async () => {
    const before = installs().length;
    await expect(installNpmEngine("fake-engine", { baseDir: base, cli: "fakebin", version: "2.0.0", freeBytes: () => 50 * 1024 ** 2 })).rejects.toThrow(/free disk space/);
    expect(installs()).toHaveLength(before);
    expect(oldCopyRuns()).toBe("1.0.0");
  });

  it("skips an automatic update when the disk is nearly full", async () => {
    const before = installs().length;
    await expect(updateNpmEngineStaged({ pkg: "fake-engine", version: "2.0.0", baseDir: base, cli: "fakebin", freeBytes: () => 50 * 1024 ** 2 })).rejects.toThrow(/free disk space/);
    expect(installs()).toHaveLength(before);
    expect(existsSync(join(enginesBinDir(base), "fakebin"))).toBe(true);
    expect(oldCopyRuns()).toBe("1.0.0");
  });

  it("refuses a package that does not provide the command asked for, and keeps the old copy", async () => {
    process.env.FAKE_NPM_MODE = "othercmd";
    await expect(installNpmEngine("fake-engine", { baseDir: base, cli: "fakebin", version: "2.0.0" })).rejects.toThrow("did not provide a `fakebin` command");
    expect(npmCopyVersion("fake-engine", base)).toBe("1.0.0");
    expect(oldCopyRuns()).toBe("1.0.0");
    expect(leftovers()).toEqual([]);
  });

  it("says so when the old copy could not be put back, keeps it aside, and restores it on the next sweep", async () => {
    process.env.FAKE_NPM_MODE = "pinned";
    const failingBack: typeof rename = async (from, to) => {
      if (String(from).includes(".npm-aside-") && String(to).endsWith("fake-engine")) throw new Error("EIO");
      return rename(from, to);
    };
    const failure = await updateNpmEngineStaged({ pkg: "fake-engine", version: "2.0.0", baseDir: base, cli: "fakebin", host: { platform: "linux", rename: failingBack } }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RecoveryPending);
    expect((failure as Error).message).toContain("could not be put back");
    expect(leftovers().some((name) => name.startsWith(".npm-aside-"))).toBe(true);
    await sweepNpmLeftovers(base);
    expect(npmCopyVersion("fake-engine", base)).toBe("1.0.0");
    expect(oldCopyRuns()).toBe("1.0.0");
    expect(leftovers()).toEqual([]);
  });

  it("looks up the newest version and installs with the caller's own environment and PATH", async () => {
    const path = `${process.env.PATH}:/synthetic-path-marker`;
    await installNpmEngine("fake-engine", { baseDir: base, cli: "fakebin", env: { ...process.env, FAKE_MARK: "synthetic-mark", XAI_API_KEY: "synthetic-credential" }, path });
    const records = readFileSync(process.env.FAKE_NPM_ENV_LOG!, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { verb: string; mark: string | null; secret: string | null; path: string });
    const seen = records.slice(-2);
    expect(seen.map((record) => record.verb)).toEqual(["view", "install"]);
    for (const record of seen) {
      expect(record.mark).toBe("synthetic-mark");
      expect(record.secret).toBeNull();
      expect(record.path).toBe(path);
    }
  });

  it("keeps the old copy aside while a sweep cannot restore it", async () => {
    process.env.FAKE_NPM_MODE = "pinned";
    const failingBack: typeof rename = async (from, to) => {
      if (String(from).includes(".npm-aside-") && String(to).endsWith("fake-engine")) throw new Error("EIO");
      return rename(from, to);
    };
    await updateNpmEngineStaged({ pkg: "fake-engine", version: "2.0.0", baseDir: base, cli: "fakebin", host: { platform: "linux", rename: failingBack } }).catch(() => {});
    await sweepNpmLeftovers(base, failingBack);
    expect(leftovers().some((name) => name.startsWith(".npm-aside-"))).toBe(true);
    await sweepNpmLeftovers(base);
    expect(oldCopyRuns()).toBe("1.0.0");
    expect(leftovers()).toEqual([]);
  });

  it("writes down a command it could not restore, and a sweep restores it", async () => {
    process.env.FAKE_NPM_MODE = "pinned";
    const link = join(enginesBinDir(base), "fakebin");
    const oldTarget = readlinkSync(link);
    const failure = await updateNpmEngineStaged({ pkg: "fake-engine", version: "2.0.0", baseDir: base, cli: "fakebin", host: { platform: "linux", rename, restore: async (entry) => { rmSync(entry.path, { force: true }); throw new Error("EIO"); } } }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RecoveryPending);
    expect(existsSync(link)).toBe(false);
    await sweepNpmLeftovers(base);
    expect(readlinkSync(link)).toBe(oldTarget);
    expect(oldCopyRuns()).toBe("1.0.0");
    expect(leftovers()).toEqual([]);
  });

  it("checks the old command through the same file the staged check uses on Windows", () => {
    expect(commandPath("/p", "fakebin", "win32")).toBe(join("/p", "fakebin.cmd"));
    expect(commandPath("/p", "fakebin", "linux")).toBe(join("/p", "bin", "fakebin"));
  });

  const asides = () => leftovers().filter((name) => name.startsWith(".npm-aside-"));
  const failRestoreOnce = async () => {
    process.env.FAKE_NPM_MODE = "pinned";
    const failure = await updateNpmEngineStaged({ pkg: "fake-engine", version: "2.0.0", baseDir: base, cli: "fakebin", host: { platform: "linux", rename, restore: async (entry) => { rmSync(entry.path, { force: true }); throw new Error("EIO"); } } }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RecoveryPending);
    delete process.env.FAKE_NPM_MODE;
  };

  it("does not let an old recovery record overwrite a later successful install", async () => {
    await failRestoreOnce();
    await installNpmEngine("fake-engine", { baseDir: base, cli: "fakebin", version: "2.0.0" });
    expect(oldCopyRuns()).toBe("2.0.0");
    await sweepNpmLeftovers(base);
    await sweepNpmLeftovers(base);
    expect(oldCopyRuns()).toBe("2.0.0");
    expect(npmCopyVersion("fake-engine", base)).toBe("2.0.0");
    expect(asides()).toEqual([]);
  });

  it("keeps the recovery data across sweeps while the old command still does not start", async () => {
    await failRestoreOnce();
    const cli = join(enginesPrefix(base), "lib", "node_modules", "fake-engine", "cli.js");
    const good = readFileSync(cli, "utf8");
    writeFileSync(cli, "#!/usr/bin/env node\nconsole.error('Error: broken'); process.exit(1);\n");
    await sweepNpmLeftovers(base);
    await sweepNpmLeftovers(base);
    expect(asides()).toHaveLength(1);
    writeFileSync(cli, good);
    await sweepNpmLeftovers(base);
    expect(oldCopyRuns()).toBe("1.0.0");
    expect(asides()).toEqual([]);
  });

  it("keeps a recovery record it cannot read", async () => {
    const aside = join(dirname(enginesPrefix(base)), ".npm-aside-unreadable");
    mkdirSync(aside);
    writeFileSync(join(aside, "aside.json"), "{not json");
    await sweepNpmLeftovers(base);
    expect(existsSync(aside)).toBe(true);
  });

  it("stops the switch and keeps the old copy when the recovery record cannot be written", async () => {
    let writes = 0;
    const failing = (async (...args: Parameters<typeof writeFile>) => {
      writes += 1;
      if (writes > 1) throw new Error("ENOSPC");
      return writeFile(...args);
    }) as typeof writeFile;
    await expect(updateNpmEngineStaged({ pkg: "fake-engine", version: "2.0.0", baseDir: base, cli: "fakebin", host: { platform: "linux", rename, write: failing } })).rejects.toThrow("ENOSPC");
    expect(oldCopyRuns()).toBe("1.0.0");
    expect(npmCopyVersion("fake-engine", base)).toBe("1.0.0");
    expect(asides()).toEqual([]);
    const first = (async () => { throw new Error("EDQUOT"); }) as unknown as typeof writeFile;
    await expect(updateNpmEngineStaged({ pkg: "fake-engine", version: "2.0.0", baseDir: base, cli: "fakebin", host: { platform: "linux", rename, write: first } })).rejects.toThrow("EDQUOT");
    expect(oldCopyRuns()).toBe("1.0.0");
    expect(asides()).toEqual([]);
  });

  it("leaves staging and recovery folders alone while an install runs", async () => {
    const tools = dirname(enginesPrefix(base));
    const aside = join(tools, ".npm-aside-active");
    const staging = join(tools, ".npm-staging-active");
    mkdirSync(aside);
    mkdirSync(staging);
    writeFileSync(join(aside, "aside.json"), JSON.stringify({ pkg: "fake-engine", command: "fakebin", version: "1.0.0", commands: [] }));
    let finish = () => {};
    const run = oneNpmRunPer("fake-engine", base, () => new Promise<void>((resolve) => { finish = resolve; }));
    await sweepNpmLeftovers(base);
    expect(existsSync(aside)).toBe(true);
    expect(existsSync(staging)).toBe(true);
    expect(oldCopyRuns()).toBe("1.0.0");
    finish();
    await run;
    await sweepNpmLeftovers(base);
    expect(existsSync(aside)).toBe(false);
    expect(existsSync(staging)).toBe(false);
  });

  it("holds an install back while a sweep is recovering", async () => {
    const aside = join(dirname(enginesPrefix(base)), ".npm-aside-slow");
    mkdirSync(join(aside, "package"), { recursive: true });
    writeFileSync(join(aside, "aside.json"), JSON.stringify({ pkg: "other-engine", command: "otherbin", version: "1.0.0", commands: [] }));
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slowRename = (async (...args: Parameters<typeof rename>) => { await gate; return rename(...args); }) as typeof rename;
    const sweep = sweepNpmLeftovers(base, slowRename);
    let started = false;
    const run = oneNpmRunPer("fake-engine", base, async () => { started = true; });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(started).toBe(false);
    release();
    await sweep;
    await run;
    expect(started).toBe(true);
  });

  it("restores only paths inside the engine bin folder", async () => {
    const aside = join(dirname(enginesPrefix(base)), ".npm-aside-paths");
    mkdirSync(aside);
    const outside = join(scratch, "outside-file");
    const inside = join(enginesBinDir(base), "extra");
    const data = Buffer.from("x").toString("base64");
    writeFileSync(join(aside, "aside.json"), JSON.stringify({ pkg: "fake-engine", command: "fakebin", version: "1.0.0", commands: [{ path: outside, data }, { path: inside, data }] }));
    await sweepNpmLeftovers(base);
    expect(existsSync(outside)).toBe(false);
    expect(existsSync(inside)).toBe(true);
    expect(existsSync(aside)).toBe(false);
  });
});
