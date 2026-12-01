import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, statfsSync, unlinkSync } from "node:fs";
import { lstat, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { writeFileAtomic } from "./atomic.ts";

/** Kept beside the thread folders, not inside one: a bot that writes in its folder cannot change what a restore clones. */
export function prunedManifest(threadFolder: string): string {
  const thread = resolve(threadFolder);
  return join(dirname(dirname(thread)), ".pruned", basename(dirname(thread)), `${basename(thread)}.json`);
}

/** A server-owned list of folders that a prune moved aside and proved intact. Only a listed folder is deleted later. */
const removalsDir = (root: string): string => join(root, ".pruned", ".removals");

const DAY_MS = 86_400_000;
const IDLE_MS = 3 * DAY_MS;
const LOW_DISK_IDLE_MS = DAY_MS;
const LOW_FREE_FRACTION = 0.15;
const LOW_FREE_BYTES = 5 * 2 ** 30;
const SCAN_DEPTH = 3;
// A bot controls the clone's own config. These settings stop the config from starting a program while the server asks git for state.
const GIT_SAFE = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "core.sshCommand=false", "-c", "protocol.ext.allow=never", "-c", "remote.origin.uploadpack=git-upload-pack", "-c", "remote.origin.receivepack=git-receive-pack", "-c", "core.gitProxy=", "-c", "core.askPass=", "-c", "credential.helper=", "-c", "core.attributesFile=/dev/null", "-c", "extensions.partialClone="];
const GIT_TIMEOUT_MS = 60_000;
const TRASH_PREFIX = ".seira-pruning-";

const uses = new Map<string, number>();
/** Every use of a task folder calls this. A prune that sees a new count since its checks began keeps the clone. */
export function noteWorkspaceUse(botId: string, threadId: string): void {
  const key = `${botId}/${threadId}`;
  uses.set(key, (uses.get(key) ?? 0) + 1);
}
const useCount = (botId: string, threadId: string): number => uses.get(`${botId}/${threadId}`) ?? 0;

export interface PruneThread {
  busy: boolean;
  archived: boolean;
  /** Last activity in ms. null: age the clone by its own `.git` folder. */
  activityAt: number | null;
}

export interface PruneDeps {
  root: string;
  /** null: never prune this thread. */
  thread(botId: string, threadId: string): PruneThread | null;
  now?: () => number;
  idleMs?: number;
  /** Origins a prune may fetch from. Default: https only. */
  origin?: RegExp;
}

export interface PrunedClone { path: string; origin: string; branch: string | null; head: string; refs?: Array<{ name: string; sha: string }>; prunedAt: number }
export interface PruneResult { removed: string[]; kept: Array<{ path: string; reason: string }>; freedBytes: number }

class Keep extends Error {}

/** Git sees no user-level settings, no credential helper and none of the server's secrets: only what it needs to find programs, certificates and a proxy. */
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_NO_LAZY_FETCH: "1", HOME: tmpdir(), LC_ALL: "C" };
  for (const key of ["PATH", "SSL_CERT_FILE", "SSL_CERT_DIR", "HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy"]) if (process.env[key]) env[key] = process.env[key];
  return env;
}

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((done, fail) => {
    execFile("git", [...GIT_SAFE, ...args], { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 2 ** 20, env: { ...gitEnv(), GIT_CEILING_DIRECTORIES: dirname(resolve(cwd)) } }, (error, stdout) => {
      if (error) fail(error); else done(stdout);
    });
  });
}

/** Only an https origin is fetched: any other address could start a program or reach a private network. */
const HTTPS_ORIGIN = /^https:\/\/[^\s/@]+(?::[^\s/@]*)?@?[^\s]*$/;
const CONFIG_ALLOWED: Array<RegExp> = [
  /^core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks)$/,
  /^remote\..+\.(url|fetch)$/,
  /^branch\..+\.(remote|merge|rebase)$/,
  /^user\.(name|email)$/,
];

/** Reads the clone's own settings as a plain file, away from the clone. A key outside the allowlist, such as a filter, a credential helper or an include, keeps the clone. */
async function assertConfig(clone: string, originOk: RegExp): Promise<string> {
  // Git must read the very file that is checked: a plain .git folder, with no link to another git folder or per-worktree settings.
  const marker = await lstat(join(clone, ".git")).catch(() => null);
  if (!marker?.isDirectory()) throw new Keep("clone-settings");
  for (const extra of ["commondir", "gitdir", "config.worktree", join("objects", "info", "alternates")]) if (existsSync(join(clone, ".git", extra))) throw new Keep("clone-settings");
  for (const need of ["HEAD", "objects", "refs"]) if (!(await lstat(join(clone, ".git", need)).catch(() => null))) throw new Keep("clone-settings");
  const raw = await git(tmpdir(), ["config", "--file", join(clone, ".git", "config"), "--no-includes", "--list", "-z"]).catch(() => { throw new Keep("config-unreadable"); });
  let origin = "";
  for (const entry of raw.split("\0").filter(Boolean)) {
    const split = entry.indexOf("\n"), key = split < 0 ? entry : entry.slice(0, split), value = split < 0 ? "" : entry.slice(split + 1);
    if (!CONFIG_ALLOWED.some((rule) => rule.test(key))) throw new Keep("clone-settings");
    if (key === "core.repositoryformatversion" && value !== "0") throw new Keep("clone-settings");
    if (key === "remote.origin.url") origin = value;
  }
  if (!origin) throw new Keep("no-origin");
  if (!originOk.test(origin)) throw new Keep("origin-not-https");
  return origin;
}

/** What a clone holds that a remote could not give back. */
interface Facts { origin: string; branch: string | null; head: string; refs: Array<{ name: string; sha: string }> }

const gitCode = (error: unknown): unknown => (error as { code?: unknown }).code;

async function subdirectories(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch { return []; }
}

async function findClones(thread: string, depth = 1): Promise<string[]> {
  const found: string[] = [];
  for (const name of await subdirectories(thread)) {
    if (name === ".git" || name === "node_modules") continue;
    const dir = join(thread, name);
    const marker = await lstat(join(dir, ".git")).catch(() => null);
    if (marker?.isDirectory()) found.push(dir);
    else if (!marker && depth < SCAN_DEPTH) found.push(...await findClones(dir, depth + 1));
  }
  return found;
}

async function treeBytes(dir: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) total += await treeBytes(path);
    else total += (await lstat(path).catch(() => null))?.size ?? 0;
  }
  return total;
}

async function assertSafe(clone: string, originOk: RegExp): Promise<Facts> {
  const origin = await assertConfig(clone, originOk);
  const status = (await git(clone, ["status", "--porcelain", "--ignored=matching"])).split("\n").filter(Boolean);
  for (const line of status) {
    throw new Keep(line.startsWith("!! ") ? "ignored-files" : "dirty");
  }
  if ((await git(clone, ["stash", "list"])).trim()) throw new Keep("stash");
  if ((await git(clone, ["worktree", "list", "--porcelain"])).split("\n").filter((line) => line.startsWith("worktree ")).length > 1) throw new Keep("worktrees");
  // The remote-tracking refs prove nothing until a fetch makes them match the live remote.
  await git(clone, ["fetch", "--quiet", "--prune", "origin"]).catch(() => { throw new Keep("remote-unreachable"); });
  // A restore clones origin alone, so only origin counts as a safe place.
  if ((await git(clone, ["rev-list", "-n", "1", "--branches", "--tags", "HEAD", "--not", "--remotes=origin"])).trim()) throw new Keep("unpushed");
  const refs = await refsOf(clone);
  const remoteTags = new Map<string, string>();
  for (const line of (await git(clone, ["ls-remote", "--tags", "origin"]).catch(() => { throw new Keep("remote-unreachable"); })).split("\n")) {
    const [sha, name] = line.split("\t");
    if (sha && name && !name.endsWith("^{}")) remoteTags.set(name, sha);
  }
  for (const ref of refs.annotated) if (remoteTags.get(ref) === undefined || remoteTags.get(ref) !== refs.list.find((entry) => entry.name === ref)?.sha) throw new Keep("tag-not-on-origin");
  const branch = (await git(clone, ["symbolic-ref", "-q", "--short", "HEAD"]).catch(() => "")).trim() || null;
  return { origin, branch, head: (await git(clone, ["rev-parse", "HEAD"])).trim(), refs: refs.list };
}

/** Every local branch and tag. Any other ref (notes, replace) is state the restore cannot bring back, so it keeps the clone. */
async function refsOf(clone: string): Promise<{ list: Array<{ name: string; sha: string }>; annotated: string[] }> {
  const list: Array<{ name: string; sha: string }> = [], annotated: string[] = [];
  for (const line of (await git(clone, ["for-each-ref", "--format=%(refname) %(objectname) %(objecttype)"])).split("\n").filter(Boolean)) {
    const [name, sha, type] = line.split(" ");
    if (name.startsWith("refs/remotes/")) continue;
    if (!name.startsWith("refs/heads/") && !name.startsWith("refs/tags/")) throw new Keep("other-refs");
    list.push({ name, sha });
    if (type === "tag") annotated.push(name);
  }
  return { list, annotated };
}

/** The removed folder must still match what the checks saw: the same head, the same refs, nothing to commit. */
async function unchanged(dir: string, facts: Facts, originOk: RegExp): Promise<boolean> {
  try {
    if (await assertConfig(dir, originOk) !== facts.origin) return false;
    if ((await git(dir, ["status", "--porcelain", "--ignored=matching"])).trim()) return false;
    if ((await git(dir, ["rev-parse", "HEAD"])).trim() !== facts.head) return false;
    return JSON.stringify((await refsOf(dir)).list) === JSON.stringify(facts.refs);
  } catch { return false; }
}

function readManifest(file: string): PrunedClone[] {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { clones?: PrunedClone[] };
    return Array.isArray(parsed.clones) ? parsed.clones : [];
  } catch (error) {
    if (gitCode(error) === "ENOENT") return [];
    throw error;
  }
}

function writeManifest(folder: string, clones: PrunedClone[]): void {
  const file = prunedManifest(folder);
  if (clones.length) mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  if (clones.length) writeFileAtomic(file, JSON.stringify({ clones }, null, 2), { mode: 0o600 });
  else try { unlinkSync(file); } catch { /* already gone */ }
}

/** Deletes moved-aside folders that an earlier pass listed and proved intact; a record that points outside the task folders is dropped unread. */
async function sweepRemovals(root: string): Promise<void> {
  let records: string[];
  try { records = readdirSync(removalsDir(root)); } catch { return; }
  for (const name of records) {
    const record = join(removalsDir(root), name);
    try {
      const { trash } = JSON.parse(readFileSync(record, "utf8")) as { trash?: string };
      const path = typeof trash === "string" ? resolve(trash) : "";
      const inside = path && relative(root, path).split(sep).every((part) => part && part !== "..") && basename(path).startsWith(TRASH_PREFIX);
      if (inside) {
        const stat = await lstat(path).catch(() => null);
        if (stat?.isDirectory()) await rm(path, { recursive: true, force: true });
      }
      unlinkSync(record);
    } catch { /* kept: retried at the next pass */ }
  }
}

export async function pruneTaskWorkspaces(deps: PruneDeps): Promise<PruneResult> {
  const now = deps.now ?? Date.now, idleMs = deps.idleMs ?? IDLE_MS;
  const result: PruneResult = { removed: [], kept: [], freedBytes: 0 };
  const root = realpathSync(deps.root);
  const idleEnough = (state: PruneThread, cloneAge: number): boolean => state.archived || now() - (state.activityAt ?? cloneAge) >= idleMs;
  const originOk = deps.origin ?? HTTPS_ORIGIN;
  await sweepRemovals(root);
  for (const botId of (await subdirectories(root)).filter((name) => !name.startsWith("."))) {
    for (const threadId of await subdirectories(join(root, botId))) {
      const folder = join(root, botId, threadId);
      const state = deps.thread(botId, threadId);
      if (!state || state.busy) continue;
      for (const clone of await findClones(folder)) {
        try {
          const seen = useCount(botId, threadId);
          // Read before the fetch, which itself touches the .git folder.
          const cloneAge = state.activityAt === null ? statSync(join(clone, ".git")).mtimeMs : 0;
          if (!idleEnough(state, cloneAge)) continue;
          const identity = lstatSync(clone), folderIdentity = lstatSync(folder);
          const facts = await assertSafe(clone, originOk);
          const bytes = await treeBytes(clone);
          const entry: PrunedClone = { path: relative(folder, clone), ...facts, prunedAt: now() };
          const kept = readManifest(prunedManifest(folder)).filter((old) => old.path !== entry.path && !existsSync(join(folder, old.path)));
          writeManifest(folder, [...kept, entry]);
          // From the fresh checks to the rename nothing awaits, so no turn can start in between.
          const fresh = deps.thread(botId, threadId);
          if (!fresh || fresh.busy || !idleEnough(fresh, cloneAge) || useCount(botId, threadId) !== seen) throw new Keep("in-use");
          const now2 = lstatSync(clone), folderNow = lstatSync(folder);
          const inside = (base: string, path: string): boolean => relative(base, path).split(sep).every((part) => part && part !== "..") && relative(base, path) !== "";
          if (now2.isSymbolicLink() || folderNow.isSymbolicLink() || now2.ino !== identity.ino || now2.dev !== identity.dev || folderNow.ino !== folderIdentity.ino
            || realpathSync(folder) !== join(root, botId, threadId) || !inside(realpathSync(folder), realpathSync(clone))) throw new Keep("outside");
          const trash = join(folder, `${TRASH_PREFIX}${randomUUID()}`);
          renameSync(clone, trash);
          // Work that started after the checks is in the moved folder now: put it back untouched.
          if (!await unchanged(trash, facts, originOk)) {
            try { renameSync(trash, clone); } catch { /* a restore took the place: the moved folder stays, unlisted */ }
            throw new Keep("changed-during-check");
          }
          mkdirSync(removalsDir(root), { recursive: true, mode: 0o700 });
          const record = join(removalsDir(root), `${randomUUID()}.json`);
          writeFileAtomic(record, JSON.stringify({ trash }), { mode: 0o600 });
          result.removed.push(clone);
          result.freedBytes += bytes;
          await rm(trash, { recursive: true, force: true }).then(() => unlinkSync(record)).catch(() => {});
        } catch (error) {
          result.kept.push({ path: clone, reason: error instanceof Keep ? error.message : "check-failed" });
        }
      }
    }
  }
  return result;
}

const restoring = new Map<string, Promise<RestoreResult>>();
export interface RestoreResult { restored: string[]; failed: Array<{ path: string; reason: string }> }

/** Walks up to the nearest folder that exists, so a check can run before anything is created. */
function nearestExisting(path: string): string {
  let dir = path;
  while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
  return dir;
}

const within = (base: string, path: string): boolean => relative(base, path).split(sep).every((part) => part !== "..") && !isAbsolute(relative(base, path));

/** True when a folder that stands where a pruned clone was still holds the saved work: the saved commit is its head or behind it, and every saved ref object is present. */
async function holdsSavedWork(dir: string, entry: PrunedClone, originOk: RegExp): Promise<boolean> {
  try {
    await assertConfig(dir, originOk);
    await git(dir, ["merge-base", "--is-ancestor", entry.head, "HEAD"]);
    for (const ref of entry.refs ?? []) await git(dir, ["cat-file", "-e", ref.sha]);
    return true;
  } catch { return false; }
}

/** The saved path must stay inside this exact thread folder, by real path, whether or not the clone folder exists yet. Returns the destination. */
function checkedDestination(threadFolder: string, entry: PrunedClone): string {
  const folder = resolve(threadFolder), dest = resolve(folder, entry.path), outside = new Error("The saved clone path is outside the thread folder.");
  if (isAbsolute(entry.path) || relative(folder, dest).startsWith("..") || dest === folder) throw outside;
  const realFolder = realpathSync(folder);
  if (existsSync(dest) || lstatSync(dest, { throwIfNoEntry: false })) {
    const stat = lstatSync(dest);
    if (stat.isSymbolicLink() || !stat.isDirectory() || !within(realFolder, realpathSync(dest)) || realpathSync(dest) === realFolder) throw outside;
  } else if (!within(realFolder, realpathSync(nearestExisting(dirname(dest))))) throw outside;
  return dest;
}

/** Clones the saved origin again and proves the exact saved commit and refs are back. Never returns a clone at another commit. */
export async function restorePrunedClone(threadFolder: string, entry: PrunedClone, originOk: RegExp = HTTPS_ORIGIN): Promise<string> {
  const folder = resolve(threadFolder), dest = resolve(folder, entry.path);
  checkedDestination(folder, entry);
  if (!originOk.test(entry.origin)) throw new Error("The saved origin is not valid.");
  if (existsSync(dest)) throw new Error("The clone folder already exists.");
  if ((entry.refs ?? []).some((ref) => !/^refs\/(heads|tags)\/[^\s]+$/.test(ref.name) || ref.name.includes("..") || !/^[0-9a-f]{40,64}$/.test(ref.sha)) || !/^[0-9a-f]{40,64}$/.test(entry.head)) throw new Error("A saved commit or ref is not valid.");
  const realFolder = realpathSync(folder);
  if (!within(realFolder, realpathSync(nearestExisting(dirname(dest))))) throw new Error("The saved clone path is outside the thread folder.");
  mkdirSync(dirname(dest), { recursive: true });
  if (!within(realFolder, realpathSync(dirname(dest)))) throw new Error("The saved clone path is outside the thread folder.");
  try {
    await git(folder, ["clone", "-q", entry.origin, dest]);
    await git(dest, ["cat-file", "-e", `${entry.head}^{commit}`]);
    if (entry.branch) await git(dest, ["checkout", "-q", "-B", entry.branch, entry.head]);
    else await git(dest, ["checkout", "-q", "--detach", entry.head]);
    if ((await git(dest, ["rev-parse", "HEAD"])).trim() !== entry.head) throw new Error("The restored clone is at another commit.");
    for (const ref of entry.refs ?? []) {
      await git(dest, ["cat-file", "-e", ref.sha]);
      await git(dest, ["update-ref", ref.name, ref.sha]);
    }
    return dest;
  } catch (error) {
    await rm(dest, { recursive: true, force: true }).catch(() => {});
    throw new Error(`The saved commit is not available from the remote: ${(error instanceof Error ? error.message.split("\n")[0] : String(error)).replace(/\/\/[^\s/@]+@/g, "//")}`);
  }
}

/** Brings back every clone that was pruned from this thread folder. An entry leaves the manifest only after its clone is verified. */
export function restorePrunedClones(threadFolder: string, originOk: RegExp = HTTPS_ORIGIN): Promise<RestoreResult> {
  const folder = resolve(threadFolder);
  const running = restoring.get(folder);
  if (running) return running;
  const job = (async (): Promise<RestoreResult> => {
    const result: RestoreResult = { restored: [], failed: [] };
    let entries: PrunedClone[];
    try { entries = readManifest(prunedManifest(folder)); } catch { return result; }
    const left: PrunedClone[] = [];
    for (const entry of entries) {
      const dest = resolve(folder, entry.path);
      let placed = true;
      try { checkedDestination(folder, entry); } catch (error) { placed = false; left.push(entry); result.failed.push({ path: entry.path, reason: error instanceof Error ? error.message : String(error) }); }
      if (!placed) continue;
      if (existsSync(dest)) {
        if (await holdsSavedWork(dest, entry, originOk)) continue;
        left.push(entry);
        result.failed.push({ path: entry.path, reason: "A folder is there now, but it does not hold the saved work." });
        continue;
      }
      try { result.restored.push(await restorePrunedClone(folder, entry, originOk)); }
      catch (error) { left.push(entry); result.failed.push({ path: entry.path, reason: error instanceof Error ? error.message : String(error) }); }
    }
    writeManifest(folder, left);
    return result;
  })().finally(() => restoring.delete(folder));
  restoring.set(folder, job);
  return job;
}

type FsStats = (path: string) => { bsize: number; bavail: number; blocks: number };

export function diskIsLow(dir: string, stat: FsStats = statfsSync as unknown as FsStats): boolean {
  try {
    const stats = stat(dir), free = Number(stats.bavail) * Number(stats.bsize), total = Number(stats.blocks) * Number(stats.bsize);
    return total > 0 && (free / total < LOW_FREE_FRACTION || free < LOW_FREE_BYTES);
  } catch { return false; }
}

export function startWorkspacePrune(deps: PruneDeps & { log?: (line: string) => void }): () => void {
  const log = deps.log ?? (() => {});
  let running = false, lastRun = 0;
  const tick = async (): Promise<void> => {
    const low = diskIsLow(deps.root);
    if (running || (!low && Date.now() - lastRun < 6 * 3_600_000)) return;
    running = true;
    try {
      const result = await pruneTaskWorkspaces({ ...deps, idleMs: low ? LOW_DISK_IDLE_MS : IDLE_MS });
      lastRun = Date.now();
      log(`task workspaces: removed ${result.removed.length} clone(s), kept ${result.kept.length}, freed ${Math.round(result.freedBytes / 2 ** 20)} MiB${low ? " (low disk)" : ""}`);
    } catch (error) {
      log(`task workspaces: prune failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally { running = false; }
  };
  const first = setTimeout(() => void tick(), 120_000), timer = setInterval(() => void tick(), 30 * 60_000);
  first.unref(); timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}
