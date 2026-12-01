// Updating an npm engine in the app's prefix without ever leaving it half-installed. npm installs the new version into a
// staging prefix beside the real one; its command must start there and name the version; then the package folder takes
// the old one's place by rename (same filesystem) and its commands are moved next to it. npm writes those commands with
// paths relative to the prefix (POSIX links into ../lib/node_modules, Windows shims through %~dp0), so they work from
// either prefix. The old folder waits aside until the moved copy has started again, and comes back on any failure.
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { lstat, mkdir, readFile, readlink, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { DATA_DIR } from "./config.ts";
import {
  assertDiskRoom, enginesPrefix, npmBinIn, npmEnvironment, npmInstallArgs, npmModulesIn, NPM_INSTALL_TIMEOUT_MS, exclusiveSweep, oneNpmRunPer, PROBE_TIMEOUT_MS, runNpm, tail,
} from "./engine-install.ts";
import { replaceFile } from "./engine-standalone.ts";
import { resetPathCache } from "./env-path.ts";
import { execCli } from "./procs.ts";

const STAGING_PREFIX = ".npm-staging-";
const ASIDE_PREFIX = ".npm-aside-";
const ASIDE_RECORD = "aside.json";
const ASIDE_PACKAGE = "package";

export interface StagedNpmUpdate {
  pkg: string;
  version: string;
  baseDir?: string;
  /** The command to check; the package's first command when it is not one of them. */
  cli?: string;
  /** Stops the update unless the package provides `cli`, instead of falling back to its first command. */
  requireCli?: boolean;
  env?: NodeJS.ProcessEnv;
  /** The PATH npm and the checked command run with; the app's own when omitted. */
  path?: string;
  timeoutMs?: number;
  /** Runs on the staged command once it has started, just before anything is replaced: a reason stops the update. */
  beforeSwitch?: (command: string) => Promise<string | null>;
  /** Tests only: free bytes on the install disk. */
  freeBytes?: () => number | null;
  /** Tests only: the platform whose file locks apply, and the rename that meets them. */
  host?: { platform: NodeJS.Platform; rename: typeof rename; restore?: (entry: SavedEntry) => Promise<void>; write?: typeof writeFile };
}

/** The update was stopped before the switch because something still holds the engine; the old copy is untouched. */
export class EngineInUse extends Error {}

/** The switch failed and the old copy could not be put back; it waits aside for the next sweep to restore. */
export class RecoveryPending extends Error {}

function toolsDir(baseDir: string): string {
  return dirname(enginesPrefix(baseDir));
}

function packageDir(prefix: string, pkg: string): string {
  return join(npmModulesIn(prefix), ...pkg.split("/"));
}

function readVersion(dir: string): string | null {
  try {
    const { version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version?: unknown };
    return typeof version === "string" && version ? version : null;
  } catch {
    return null;
  }
}

/** The commands a package declares, as npm names them. */
export function npmCommandNames(dir: string, pkg: string): string[] {
  try {
    const { bin } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { bin?: unknown };
    if (typeof bin === "string") return [basename(pkg)];
    return bin && typeof bin === "object" ? Object.keys(bin).filter((name) => /^[\w.-]+$/u.test(name)) : [];
  } catch {
    return [];
  }
}

/** What npm puts in its bin folder for one command: a link on POSIX, three shims on Windows. */
function commandEntries(name: string): string[] {
  return process.platform === "win32" ? [name, `${name}.cmd`, `${name}.ps1`] : [name];
}

/** The file that runs command `name` from `prefix`: the link on POSIX, the `.cmd` shim on Windows. */
export function commandPath(prefix: string, name: string, platform: NodeJS.Platform = process.platform): string {
  return join(npmBinIn(prefix, platform), platform === "win32" ? `${name}.cmd` : name);
}

/** Null when `<command> --version` exits cleanly and names `version`; otherwise what went wrong. */
export function versionFailure(command: string, version: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise((resolveProbe) => {
    execCli(command, ["--version"], { env, timeout: PROBE_TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: 64 * 1024 }, (error, stdout, stderr) => {
      const lines = stripVTControlCharacters(`${stdout}\n${stderr ?? ""}`).split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
      if (error) return resolveProbe((lines.find((line) => /^\w*Error: /u.test(line)) ?? lines[0] ?? error.message).slice(0, 400));
      if (!lines.some((line) => line.includes(version))) return resolveProbe(`it reported version ${(lines[0] ?? "nothing").slice(0, 80)}, not ${version}`);
      resolveProbe(null);
    });
  });
}

export type SavedEntry = { path: string; link: string } | { path: string; data: Buffer } | { path: string; absent: true };

async function saveEntry(path: string): Promise<SavedEntry> {
  const info = await lstat(path).catch(() => null);
  if (!info) return { path, absent: true };
  return info.isSymbolicLink() ? { path, link: await readlink(path) } : { path, data: await readFile(path) };
}

async function restoreEntry(entry: SavedEntry): Promise<void> {
  await rm(entry.path, { force: true });
  if ("link" in entry) await symlink(entry.link, entry.path);
  else if ("data" in entry) await writeFile(entry.path, entry.data, { mode: 0o755 });
}

type StoredEntry = { path: string; link?: string; data?: string; absent?: true };

function storeEntry(entry: SavedEntry): StoredEntry {
  if ("link" in entry) return { path: entry.path, link: entry.link };
  if ("data" in entry) return { path: entry.path, data: entry.data.toString("base64") };
  return { path: entry.path, absent: true };
}

function loadEntry(stored: StoredEntry): SavedEntry {
  if (typeof stored.link === "string") return { path: stored.path, link: stored.link };
  if (typeof stored.data === "string") return { path: stored.path, data: Buffer.from(stored.data, "base64") };
  return { path: stored.path, absent: true };
}

function lockedError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "EPERM" || code === "EACCES" || code === "EBUSY";
}

/** Moves the staged package and its commands into the live prefix, keeping the old ones aside until the moved command
 * starts; on Windows a folder holding a running program cannot be renamed, which stops the switch before it begins. */
async function switchIn(staging: string, pkg: string, version: string, command: string, env: NodeJS.ProcessEnv, baseDir: string, fs: { platform: NodeJS.Platform; rename: typeof rename; restore?: (entry: SavedEntry) => Promise<void>; write?: typeof writeFile }): Promise<void> {
  const prefix = enginesPrefix(baseDir);
  const live = packageDir(prefix, pkg);
  const aside = join(toolsDir(baseDir), `${ASIDE_PREFIX}${randomUUID()}`);
  const kept = join(aside, ASIDE_PACKAGE);
  await mkdir(dirname(live), { recursive: true });
  await mkdir(aside, { mode: 0o700 });
  const oldVersion = readVersion(live);
  const write = fs.write ?? writeFile;
  const record = async (entries: SavedEntry[]) => {
    const file = join(aside, ASIDE_RECORD);
    await write(`${file}.tmp`, `${JSON.stringify({ pkg, command, version: oldVersion, commands: entries.map(storeEntry) })}\n`);
    await rename(`${file}.tmp`, file);
  };
  try {
    await record([]);
  } catch (error) {
    await rm(aside, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  const hadLive = existsSync(live);
  if (hadLive) {
    try {
      await fs.rename(live, kept);
    } catch (error) {
      await rm(aside, { recursive: true, force: true }).catch(() => {});
      if (fs.platform === "win32" && lockedError(error)) throw new EngineInUse(`${pkg} is still running`);
      throw error;
    }
  }
  const putBack = async () => {
    await rm(live, { recursive: true, force: true });
    if (hadLive) await fs.rename(kept, live);
  };
  try {
    await fs.rename(packageDir(staging, pkg), live);
  } catch (error) {
    if (!hadLive || await fs.rename(kept, live).then(() => true, () => false)) await rm(aside, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  const saved: SavedEntry[] = [];
  try {
    await mkdir(npmBinIn(prefix), { recursive: true });
    for (const name of npmCommandNames(live, pkg)) {
      for (const entry of commandEntries(name)) {
        const from = join(npmBinIn(staging), entry);
        if (!(await lstat(from).catch(() => null))) continue;
        const to = join(npmBinIn(prefix), entry);
        saved.push(await saveEntry(to));
        await record(saved);
        await replaceFile(from, to);
      }
    }
    const failure = await versionFailure(commandPath(prefix, command), version, env);
    if (failure) throw new Error(`${pkg} ${version} did not start once in place: ${failure}`);
  } catch (error) {
    const restore = fs.restore ?? restoreEntry;
    let restored = true;
    for (const entry of [...saved].reverse()) restored = await restore(entry).then(() => true, () => false) && restored;
    // The record already lists every command entry; should anything fail below, the aside folder is the recovery data.
    restored = await putBack().then(() => true, () => false) && restored;
    if (!restored) {
      throw new RecoveryPending(`${error instanceof Error ? error.message : String(error)}\nThe previous copy of ${pkg} could not be put back completely. It is kept aside and is restored at the next engine update check.`);
    }
    await rm(aside, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  // A file Windows still holds goes at the next sweep.
  await rm(aside, { recursive: true, force: true }).catch(() => {});
}

/** Installs `pkg@version` beside the live copy, checks it, then switches. Any failure leaves the live copy as it was. */
export function updateNpmEngineStaged(options: StagedNpmUpdate): Promise<void> {
  const baseDir = options.baseDir ?? DATA_DIR;
  return oneNpmRunPer(options.pkg, baseDir, () => stageAndSwitch(options));
}

/** `updateNpmEngineStaged` without the one-run-per-package guard, for a caller that holds it already. */
export async function stageAndSwitch(options: StagedNpmUpdate): Promise<void> {
  const baseDir = options.baseDir ?? DATA_DIR;
  const { pkg, version } = options;
  const env = npmEnvironment(options.env, options.path, undefined, baseDir);
  const staging = join(toolsDir(baseDir), `${STAGING_PREFIX}${randomUUID()}`);
  try {
    await mkdir(staging, { recursive: true, mode: 0o700 });
    assertDiskRoom(staging, pkg, options.freeBytes);
    const result = await runNpm(npmInstallArgs(staging, pkg, version), env, staging, options.timeoutMs ?? NPM_INSTALL_TIMEOUT_MS);
    if (result.code !== 0) throw new Error(`npm could not install ${pkg} ${version}.${tail(result.output)}`);
    const names = npmCommandNames(packageDir(staging, pkg), pkg);
    if (options.requireCli && options.cli && !names.includes(options.cli)) {
      throw new Error(`${pkg} ${version} did not provide a \`${options.cli}\` command. Check the package name in this engine's install descriptor.`);
    }
    const command = options.cli && names.includes(options.cli) ? options.cli : names[0];
    if (!command) throw new Error(`${pkg} ${version} has no command to run.`);
    const failure = await versionFailure(commandPath(staging, command), version, env)
      ?? await options.beforeSwitch?.(commandPath(staging, command)) ?? null;
    if (failure) throw new Error(`${pkg} ${version} does not start: ${failure}`);
    await switchIn(staging, pkg, version, command, env, baseDir, options.host ?? { platform: process.platform, rename });
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 }).catch(() => {});
  }
}

/** Removes an npm copy the app no longer uses: its commands that lead into it, then its folder. */
export async function removeNpmCopy(pkg: string, baseDir = DATA_DIR): Promise<void> {
  const prefix = enginesPrefix(baseDir);
  const live = packageDir(prefix, pkg);
  if (!existsSync(live)) return;
  const names = npmCommandNames(live, pkg);
  const aside = join(toolsDir(baseDir), `${ASIDE_PREFIX}${randomUUID()}`);
  await mkdir(aside, { mode: 0o700 });
  try {
    await rename(live, join(aside, ASIDE_PACKAGE));
  } catch (error) {
    await rm(aside, { recursive: true, force: true }).catch(() => {});
    if (process.platform === "win32" && lockedError(error)) throw new EngineInUse(`${pkg} is still running`);
    throw error;
  }
  const separator = process.platform === "win32" ? "\\" : "/";
  const marker = ["node_modules", ...pkg.split("/"), ""].join(separator);
  for (const name of names) {
    for (const entry of commandEntries(name)) {
      const path = join(npmBinIn(prefix), entry);
      const saved = await saveEntry(path).catch(() => null);
      const target = saved && "link" in saved ? saved.link : saved && "data" in saved ? saved.data.toString("utf8") : "";
      if (target.includes(marker)) await unlink(path).catch(() => {});
    }
  }
  resetPathCache();
  await rm(aside, { recursive: true, force: true }).catch(() => {});
}

/** An interrupted or failed switch leaves the old folder aside with nothing in its place: it goes back, with the commands
 * that could not be restored, and the old command must start again. The aside folder stays until all of that succeeded.
 * Staging folders and anything else aside are removed. */
export function sweepNpmLeftovers(baseDir = DATA_DIR, rename_: typeof rename = rename): Promise<void> {
  // Staging and aside folders of a run in flight are that run's working data and recovery data.
  return exclusiveSweep(baseDir, () => sweepFolders(baseDir, rename_));
}

async function sweepFolders(baseDir: string, rename_: typeof rename): Promise<void> {
  const tools = toolsDir(baseDir);
  let names: string[];
  try {
    names = readdirSync(tools);
  } catch {
    return;
  }
  for (const name of names) {
    const path = join(tools, name);
    if (name.startsWith(ASIDE_PREFIX)) {
      if (!(await recoverAside(path, baseDir, rename_))) continue;
    } else if (!name.startsWith(STAGING_PREFIX)) continue;
    await rm(path, { recursive: true, force: true }).catch(() => {});
  }
}

/** True when nothing is left to recover from this aside folder. A record that cannot be read is kept, not removed. */
async function recoverAside(path: string, baseDir: string, rename_: typeof rename): Promise<boolean> {
  let record: { pkg?: unknown; command?: unknown; version?: unknown; commands?: unknown };
  try {
    record = JSON.parse(readFileSync(join(path, ASIDE_RECORD), "utf8"));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
  if (!record || typeof record.pkg !== "string") return false;
  const prefix = enginesPrefix(baseDir);
  const live = packageDir(prefix, record.pkg);
  const version = typeof record.version === "string" ? record.version : null;
  try {
    let putBack = false;
    if (!existsSync(live) && existsSync(join(path, ASIDE_PACKAGE))) {
      await mkdir(dirname(live), { recursive: true });
      await rename_(join(path, ASIDE_PACKAGE), live);
      putBack = true;
    }
    // A newer copy in place (a later install) or no copy at all: the record is stale, and its commands must not overwrite anything.
    if (!putBack && !(version && readVersion(live) === version)) return true;
    const bin = resolve(npmBinIn(prefix));
    const commands = Array.isArray(record.commands) ? (record.commands as StoredEntry[]).map(loadEntry) : [];
    for (const entry of commands) {
      if (!resolve(entry.path).startsWith(`${bin}${sep}`)) continue;
      await restoreEntry(entry);
    }
    if (typeof record.command === "string" && version) {
      const failure = await versionFailure(commandPath(prefix, record.command), version, npmEnvironment(undefined, undefined, undefined, baseDir));
      if (failure) return false;
    }
    return true;
  } catch {
    return false;
  }
}
