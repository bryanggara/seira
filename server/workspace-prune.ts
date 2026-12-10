import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, statfsSync, unlinkSync, writeFileSync } from "node:fs";
import { lstat, open, opendir, readdir, realpath, rm, stat as statPath, type FileHandle } from "node:fs/promises";
import type { Dir } from "node:fs";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { writeFileAtomic } from "./atomic.ts";
import { boxRefusal } from "./bot-box/egress-gate.ts";
import { openGate, resolveTarget } from "./browser/egress/gate.ts";

/** A thread folder is `<root>/<bot>/<thread>`: this returns `<root>`. */
const workspaceRoot = (threadFolder: string): string => dirname(dirname(resolve(threadFolder)));

/** Kept beside the thread folders, not inside one: a bot that writes in its folder cannot change what a restore clones. */
export function prunedManifest(threadFolder: string): string {
  const thread = resolve(threadFolder);
  return join(workspaceRoot(thread), ".pruned", basename(dirname(thread)), `${basename(thread)}.json`);
}

/** A server-owned list of folders that a prune moved aside and proved intact. Only a listed folder is deleted later. */
const removalsDir = (root: string): string => join(root, ".pruned", ".removals");
/** Where every git command of a prune or a restore runs: a bot cannot write here, so it cannot change what git reads. */
const stagingDir = (root: string): string => join(root, ".pruned", ".staging");

/** The staging folder of the root that the server named. A link, another owner or another place is refused. */
function serverStaging(root: string): string {
  const staging = stagingDir(root);
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  const stat = lstatSync(staging);
  if (!stat.isDirectory() || realpathSync(staging) !== join(realpathSync(root), ".pruned", ".staging") || (process.getuid !== undefined && stat.uid !== process.getuid())) {
    throw new Error("The staging folder is not the server's own.");
  }
  return staging;
}

/** The staging folder for a thread folder that the server named. A thread or bot folder that links elsewhere is refused. */
function threadStaging(threadFolder: string): string {
  const folder = resolve(threadFolder), root = workspaceRoot(folder);
  if (realpathSync(folder) !== join(realpathSync(root), basename(dirname(folder)), basename(folder))) throw new Error("The saved clone path is outside the thread folder.");
  return serverStaging(root);
}

const DAY_MS = 86_400_000;
const IDLE_MS = 3 * DAY_MS;
const LOW_DISK_IDLE_MS = DAY_MS;
const LOW_FREE_FRACTION = 0.15;
const LOW_FREE_BYTES = 5 * 2 ** 30;
const SCAN_DEPTH = 3;
// Git never reads a repository a bot can write: every command runs on a git folder the server owns (see snapshotOf).
// These settings also stop git from starting a program or a background job, and from following a submodule.
const GIT_SAFE = [
  "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "core.sshCommand=false", "-c", "protocol.ext.allow=never",
  "-c", "remote.origin.uploadpack=git-upload-pack", "-c", "remote.origin.receivepack=git-receive-pack", "-c", "core.gitProxy=",
  "-c", "core.askPass=", "-c", "credential.helper=", "-c", "core.attributesFile=/dev/null", "-c", "extensions.partialClone=",
  "-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "fetch.writeCommitGraph=false", "-c", "fetch.recurseSubmodules=false",
  "-c", "submodule.recurse=false", "-c", "core.untrackedCache=false",
  // A fetch otherwise runs git in each alternate (the clone) to list its refs.
  "-c", "core.alternateRefsCommand=true",
];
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
  /** Decides which origins a prune may fetch from. Default: `publicHttpsOrigin()`. */
  origin?: OriginCheck;
  /** The way git reaches an origin. Default: `openPublicEgress`. */
  egress?: OpenEgress;
}

/** `git`: settings to put before the git command that contacts the origin. */
export type OriginReach = { git: string[] } | { refused: "origin-not-https" | "origin-not-public" | "remote-unreachable" };
export type OriginCheck = (origin: string) => Promise<OriginReach>;

/** A way out for git that checks every connection when git makes it. */
export interface OriginEgress {
  /** Settings that send every git connection through this way out. */
  git: string[];
  /** How many connections this way out has received. */
  connections(): number;
  close(): Promise<void>;
}
export type OpenEgress = () => Promise<OriginEgress>;

export interface PrunedClone { path: string; origin: string; branch: string | null; head: string; refs?: Array<{ name: string; sha: string }>; prunedAt: number }
export interface PruneResult { removed: string[]; kept: Array<{ path: string; reason: string }>; freedBytes: number }

class Keep extends Error {}

/** Git sees no user-level settings, no credential helper and none of the server's secrets: only what it needs to find programs and certificates.
 * A proxy setting from the environment (`HTTPS_PROXY`, `NO_PROXY`) would let git go around the egress gate, so git gets none. */
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_NO_LAZY_FETCH: "1", HOME: tmpdir(), LC_ALL: "C" };
  for (const key of ["PATH", "SSL_CERT_FILE", "SSL_CERT_DIR"]) if (process.env[key]) env[key] = process.env[key];
  return env;
}

/** `transport`: the one transport git may use, or "none". `GIT_ALLOW_PROTOCOL` overrides every git setting, so a local
 * command cannot reach the network (a submodule, a lazy fetch, a remote helper), whatever a setting says. */
function git(cwd: string, args: string[], transport: "none" | "https" | "file" = "none"): Promise<string> {
  return new Promise((done, fail) => {
    const env = { ...gitEnv(), GIT_ALLOW_PROTOCOL: transport, GIT_CEILING_DIRECTORIES: dirname(resolve(cwd)) };
    execFile("git", [...GIT_SAFE, ...args], { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 2 ** 20, env }, (error, stdout) => {
      if (error) fail(error); else done(stdout);
    });
  });
}

// A bot writes the origin, and the server reaches this machine, the local network and cloud metadata, which a boxed bot
// cannot. So the server contacts only what the bot itself could reach: a public address over https, with no redirect.
// The check below refuses an origin early. The egress gate enforces the same rule again at each connection.
// The last label of a name starts with a letter, so no other spelling of an IPv4 address (2130706433, 0x7f.1) passes as a name.
const DNS_LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HTTPS_ORIGIN = new RegExp(`^https://(?<host>(?:${DNS_LABEL}\\.)*[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?|\\d{1,3}(?:\\.\\d{1,3}){3}|\\[[0-9a-f:.]+\\])(?::(?<port>\\d{1,5}))?(?<path>/[a-z0-9._~/+-]*)?$`, "i");
const HTTPS_ONLY = ["-c", "protocol.allow=never", "-c", "protocol.https.allow=always", "-c", "http.followRedirects=false"];
const LOOKUP_TIMEOUT_MS = 10_000;

async function lookupAll(host: string): Promise<string[]> {
  return (await resolveTarget(host)).map((answer) => answer.address);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error("timed out")), ms); timer.unref(); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

export interface OriginCheckOptions {
  resolve?: (host: string) => Promise<string[]>;
}

/** Allows an https origin whose every address passes the bot box's egress rules. */
export function publicHttpsOrigin(options: OriginCheckOptions = {}): OriginCheck {
  const resolveHost = options.resolve ?? lookupAll;
  return async (origin) => {
    const groups = HTTPS_ORIGIN.exec(origin)?.groups;
    const port = Number(groups?.port ?? 443);
    if (!groups?.host || port < 1 || port > 65_535) return { refused: "origin-not-https" };
    const host = groups.host.toLowerCase();
    const literal = host.startsWith("[") ? host.slice(1, -1) : /^[\d.]+$/.test(host) ? host : null;
    if (literal !== null && !isIP(literal)) return { refused: "origin-not-https" };
    const addresses = literal !== null ? [literal] : await withTimeout(resolveHost(host), LOOKUP_TIMEOUT_MS).catch(() => []);
    if (!addresses.length) return { refused: "remote-unreachable" };
    if (await boxRefusal({ host, port }, addresses.map((address) => ({ address, family: isIP(address) })))) return { refused: "origin-not-public" };
    return { git: HTTPS_ONLY };
  };
}

/** The SOCKS5 egress gate that bots' browsers use, with the bot box's rules: it resolves each name itself, checks every
 * address, and connects only to the addresses it checked. With `socks5h`, git never resolves the name itself. */
export async function openPublicEgress(): Promise<OriginEgress> {
  let connections = 0;
  const gate = await openGate({
    resolve: (host) => { connections += 1; return resolveTarget(host); },
    decide: (target, addresses) => boxRefusal(target, addresses),
  });
  return { git: ["-c", `http.proxy=socks5h://127.0.0.1:${gate.port}`], connections: () => connections, close: () => gate.close() };
}

/** The transport a command that contacts `origin` may use. The default origin check allows https only; a test remote is a local folder. */
const transportOf = (origin: string): "https" | "file" | "none" => /^https:\/\//i.test(origin) ? "https" : isAbsolute(origin) ? "file" : "none";

class Bypassed extends Error {}

/** Runs a git command that contacts `origin`. The gate's count is a second signal, not the guarantee: the transport
 * allowlist, the server-owned git folder and the proxy setting keep git on the gate. An https command that the gate did
 * not see still fails. */
export async function throughGate<T>(egress: OriginEgress, origin: string, run: (gate: string[]) => Promise<T>): Promise<T> {
  const before = egress.connections();
  const out = await run(egress.git);
  if (/^https:/i.test(origin) && egress.connections() === before) throw new Bypassed();
  return out;
}

const CONFIG_ALLOWED: Array<RegExp> = [
  /^core\.(repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks)$/,
  /^remote\..+\.(url|fetch)$/,
  /^branch\..+\.(remote|merge|rebase)$/,
  /^user\.(name|email)$/,
];

/** Reads the clone's own settings as a plain file, away from the clone. A key outside the allowlist, such as a filter, a credential helper or an include, keeps the clone. */
async function assertConfig(clone: string, staging: string): Promise<string> {
  // Git must read the very file that is checked: a plain .git folder, with no link to another git folder or per-worktree settings.
  const marker = await lstat(join(clone, ".git")).catch(() => null);
  if (!marker?.isDirectory()) throw new Keep("clone-settings");
  for (const extra of ["commondir", "gitdir", "config.worktree", join("objects", "info", "alternates")]) if (existsSync(join(clone, ".git", extra))) throw new Keep("clone-settings");
  for (const need of ["HEAD", "objects", "refs"]) if (!(await lstat(join(clone, ".git", need)).catch(() => null))) throw new Keep("clone-settings");
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  const raw = await git(staging, ["config", "--file", join(clone, ".git", "config"), "--no-includes", "--list", "-z"]).catch(() => { throw new Keep("config-unreadable"); });
  const origins: string[] = [];
  for (const entry of raw.split("\0").filter(Boolean)) {
    const split = entry.indexOf("\n"), key = split < 0 ? entry : entry.slice(0, split), value = split < 0 ? "" : entry.slice(split + 1);
    if (!CONFIG_ALLOWED.some((rule) => rule.test(key))) throw new Keep("clone-settings");
    if (key === "core.repositoryformatversion" && value !== "0") throw new Keep("clone-settings");
    if (key === "remote.origin.url") origins.push(value);
  }
  if (!origins.length) throw new Keep("no-origin");
  // git fetches from the first url and a check could read another one.
  if (origins.length > 1) throw new Keep("clone-settings");
  return origins[0]!;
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

const MAX_REF_BYTES = 4096;
const MAX_LIST_BYTES = 64 * 2 ** 20;
const MAX_INDEX_BYTES = 512 * 2 ** 20;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** Reads a regular file in a folder a bot can write. A link, a pipe or a device fails at once and never blocks. */
function readPlain(path: string, max: number): Buffer | null {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    if (gitCode(error) === "ENOENT") return null;
    throw new Keep("clone-settings");
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > max) throw new Keep("clone-settings");
    return readFileSync(fd);
  } finally { closeSync(fd); }
}

/** A branch or tag name that git accepts and that stays inside the refs folder. */
function plainRefName(name: string): boolean {
  return /^refs\/(?:heads|tags)\/./.test(name) && ![...name].some((char) => char <= " " || char === "\u007f" || "~^:?*[\\".includes(char))
    && !name.includes("..") && !name.includes("@{") && !name.endsWith(".")
    && name.split("/").every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock"));
}

/** Loose refs under `dir`, by name; remote-tracking refs are left out, as a fetch writes them again. */
function looseRefs(dir: string, name: string, found: Map<string, string>, depth = 0): void {
  if (name === "refs/remotes") return;
  if (depth > 32) throw new Keep("other-refs");
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name), child = `${name}/${entry.name}`;
    if (entry.isDirectory()) looseRefs(path, child, found, depth + 1);
    else if (entry.isFile()) found.set(child, (readPlain(path, MAX_REF_BYTES) ?? Buffer.alloc(0)).toString("utf8").trim());
    else throw new Keep("clone-settings");
  }
}

interface Snapshot { gitDir: string; workTree: string }

/**
 * A git folder the server owns, made to read a clone that a bot can write. It holds copies of the clone's HEAD, branches,
 * tags, index, shallow list and exclude patterns, its own settings, and the clone's objects through alternates. So no
 * git command reads the clone's settings, hooks, attributes drivers or helpers, and none of them can start a fetch.
 * `strict` keeps a clone that holds what a restore cannot bring back: a stash, other refs, linked worktrees, submodules.
 */
async function snapshotOf(clone: string, staging: string, strict: boolean): Promise<Snapshot> {
  const dotGit = join(clone, ".git");
  if (!lstatSync(dotGit, { throwIfNoEntry: false })?.isDirectory() || !lstatSync(join(dotGit, "objects"), { throwIfNoEntry: false })?.isDirectory()) throw new Keep("clone-settings");
  const worktrees = lstatSync(join(dotGit, "worktrees"), { throwIfNoEntry: false });
  if (strict && worktrees && (!worktrees.isDirectory() || readdirSync(join(dotGit, "worktrees")).length)) throw new Keep("worktrees");
  if (strict && lstatSync(join(dotGit, "modules"), { throwIfNoEntry: false })) throw new Keep("submodules");
  const head = (readPlain(join(dotGit, "HEAD"), MAX_REF_BYTES) ?? Buffer.alloc(0)).toString("utf8").trim();
  const headRef = head.startsWith("ref: ") ? head.slice(5) : null;
  if (headRef === null ? !SHA.test(head) : !headRef.startsWith("refs/heads/") || !plainRefName(headRef)) throw new Keep("clone-settings");
  const refs = new Map<string, string>();
  for (const line of (readPlain(join(dotGit, "packed-refs"), MAX_LIST_BYTES) ?? Buffer.alloc(0)).toString("utf8").split("\n")) {
    if (!line || line.startsWith("#") || line.startsWith("^")) continue;
    const [sha = "", name = "", extra] = line.split(" ");
    if (extra !== undefined) throw new Keep("other-refs");
    if (!name.startsWith("refs/remotes/")) refs.set(name, sha);
  }
  if (lstatSync(join(dotGit, "refs"), { throwIfNoEntry: false })?.isDirectory()) looseRefs(join(dotGit, "refs"), "refs", refs);
  else throw new Keep("clone-settings");
  const kept: string[] = [];
  for (const [name, sha] of refs) {
    if (plainRefName(name) && SHA.test(sha)) kept.push(`${sha} ${name}\n`);
    else if (strict) throw new Keep(name === "refs/stash" ? "stash" : "other-refs");
  }
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  const gitDir = join(staging, `${randomUUID()}.git`);
  try {
    await git(staging, ["init", "-q", "--bare", "--template=", gitDir]);
    writeFileSync(join(gitDir, "HEAD"), `${head}\n`);
    writeFileSync(join(gitDir, "packed-refs"), kept.join(""));
    mkdirSync(join(gitDir, "objects", "info"), { recursive: true });
    writeFileSync(join(gitDir, "objects", "info", "alternates"), `${realpathSync(join(dotGit, "objects"))}\n`);
    const index = readPlain(join(dotGit, "index"), MAX_INDEX_BYTES), shallow = readPlain(join(dotGit, "shallow"), MAX_LIST_BYTES), exclude = readPlain(join(dotGit, "info", "exclude"), MAX_LIST_BYTES);
    if (index) writeFileSync(join(gitDir, "index"), index);
    if (shallow) writeFileSync(join(gitDir, "shallow"), shallow);
    if (exclude) {
      mkdirSync(join(gitDir, "info"), { recursive: true });
      writeFileSync(join(gitDir, "info", "exclude"), exclude);
    }
    return { gitDir, workTree: clone };
  } catch (error) {
    await rm(gitDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

async function withSnapshot<T>(clone: string, staging: string, strict: boolean, use: (snap: Snapshot) => Promise<T>): Promise<T> {
  const snap = await snapshotOf(clone, staging, strict);
  try { return await use(snap); } finally { await rm(snap.gitDir, { recursive: true, force: true }).catch(() => {}); }
}

/** A git command on the snapshot's own folder. */
const inSnapshot = (snap: Snapshot, args: string[]): Promise<string> => git(snap.gitDir, ["--git-dir", snap.gitDir, ...args]);
/** A git command that also reads the clone's files, through the snapshot's folder and settings. */
const onWorkTree = (snap: Snapshot, args: string[]): Promise<string> => git(snap.gitDir, ["--git-dir", snap.gitDir, "--work-tree", snap.workTree, ...args]);
const STATUS = ["status", "--porcelain", "--ignored=matching", "--ignore-submodules=all"];

async function assertSafe(clone: string, check: OriginCheck, openEgress: OpenEgress, staging: string): Promise<Facts> {
  const origin = await assertConfig(clone, staging);
  return withSnapshot(clone, staging, true, async (snap) => {
    // A submodule keeps work in a repository of its own, which a restore does not bring back.
    if ((await onWorkTree(snap, ["ls-files", "--stage", "-z"])).split("\0").some((entry) => entry.startsWith("160000 "))) throw new Keep("submodules");
    for (const line of (await onWorkTree(snap, STATUS)).split("\n").filter(Boolean)) {
      throw new Keep(line.startsWith("!! ") ? "ignored-files" : "dirty");
    }
    const reach = await check(origin);
    if ("refused" in reach) throw new Keep(reach.refused);
    const refs = await refsOf(snap);
    const head = (await inSnapshot(snap, ["rev-parse", "HEAD"])).trim();
    const egress = await openEgress().catch(() => { throw new Keep("egress-unavailable"); });
    try {
      // The fetch writes the checked url's branches into the snapshot, which starts with no remote-tracking refs.
      const remote = (args: string[]): Promise<string> => throughGate(egress, origin, (gate) => git(snap.gitDir, [...gate, ...reach.git, "--git-dir", snap.gitDir, ...args], transportOf(origin)))
        .catch((error: unknown) => { throw new Keep(error instanceof Bypassed ? "egress-bypassed" : "remote-unreachable"); });
      await remote(["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", origin, "+refs/heads/*:refs/remotes/origin/*"]);
      // A restore clones origin alone, so only origin counts as a safe place.
      if ((await inSnapshot(snap, ["rev-list", "-n", "1", ...new Set([head, ...refs.list.map((ref) => ref.sha)]), "--not", "--remotes=origin"])).trim()) throw new Keep("unpushed");
      const remoteTags = new Map<string, string>();
      for (const line of (await remote(["ls-remote", "--tags", origin])).split("\n")) {
        const [sha, name] = line.split("\t");
        if (sha && name && !name.endsWith("^{}")) remoteTags.set(name, sha);
      }
      for (const ref of refs.annotated) if (remoteTags.get(ref) === undefined || remoteTags.get(ref) !== refs.list.find((entry) => entry.name === ref)?.sha) throw new Keep("tag-not-on-origin");
    } finally {
      await egress.close().catch(() => {});
    }
    const branch = (await inSnapshot(snap, ["symbolic-ref", "-q", "--short", "HEAD"]).catch(() => "")).trim() || null;
    return { origin, branch, head, refs: refs.list };
  });
}

/** Every local branch and tag. Any other ref (notes, replace) is state the restore cannot bring back, so it keeps the clone. */
async function refsOf(snap: Snapshot): Promise<{ list: Array<{ name: string; sha: string }>; annotated: string[] }> {
  const list: Array<{ name: string; sha: string }> = [], annotated: string[] = [];
  for (const line of (await inSnapshot(snap, ["for-each-ref", "--format=%(refname) %(objectname) %(objecttype)"])).split("\n").filter(Boolean)) {
    const [name, sha, type] = line.split(" ");
    if (name.startsWith("refs/remotes/")) continue;
    if (!name.startsWith("refs/heads/") && !name.startsWith("refs/tags/")) throw new Keep("other-refs");
    list.push({ name, sha });
    if (type === "tag") annotated.push(name);
  }
  return { list, annotated };
}

/** The removed folder must still match what the checks saw: the same head, the same refs, nothing to commit. */
async function unchanged(dir: string, facts: Facts, staging: string): Promise<boolean> {
  try {
    if (await assertConfig(dir, staging) !== facts.origin) return false;
    return await withSnapshot(dir, staging, true, async (snap) => {
      if ((await onWorkTree(snap, STATUS)).trim()) return false;
      if ((await inSnapshot(snap, ["rev-parse", "HEAD"])).trim() !== facts.head) return false;
      return JSON.stringify((await refsOf(snap)).list) === JSON.stringify(facts.refs);
    });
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

/** A staging repository older than a day belongs to a pass that stopped before it cleaned up. */
async function sweepStaging(staging: string, now: number): Promise<void> {
  for (const name of await readdir(staging).catch(() => [] as string[])) {
    const path = join(staging, name);
    if (now - ((await lstat(path).catch(() => null))?.mtimeMs ?? now) > DAY_MS) await rm(path, { recursive: true, force: true }).catch(() => {});
  }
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

/** `kept 40 (ignored-files 31, unpushed 6, dirty 3)`: the largest reason first. */
export function summarizeKept(kept: PruneResult["kept"]): string {
  const counts = new Map<string, number>();
  for (const { reason } of kept) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  const parts = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([reason, count]) => `${reason} ${count}`);
  return parts.length ? `kept ${kept.length} (${parts.join(", ")})` : `kept ${kept.length}`;
}

const MEASURE_MAX_ENTRIES = 200_000;
const MEASURE_MAX_MS = 10_000;

export type MeasurePoint = "before-open-dir" | "after-open-dir" | "after-readdir" | "before-open-file" | "end";
/** `bytes` is set only when the walk finished with every check passing. A partial or unsupported walk has no value. */
export type OutsideMeasure = { complete: true; bytes: number } | { complete: false; unsupported?: true };

/** Bytes under `root` that sit outside every git clone. It reads only: it opens no file for its content, follows no link and removes nothing.
 * It runs only where an open folder handle has a path that names that folder (Linux with `/proc/self/fd`). Every later read and lookup goes through the handle path of a folder
 * that was opened with `O_NOFOLLOW` and matched to its lstat (same device and inode, same device as `root`), so no step names a path that can be swapped.
 * Each folder is checked again in its parent after it is read, and the root at the end. Elsewhere it returns `unsupported` and measures nothing.
 * The value is the logical size of the files seen at scan time. It is not a guarantee, because the tree can change during the walk. `complete` is false, with no value, when a limit, a failed check or a changed folder or file stopped the walk.
 * The time limit is cooperative: it is checked between entries, not enforced by a timer. `at` is a test hook that runs at each named point and `platform` replaces the platform probe. */
export async function measureOutsideClones(root: string, limits: { maxEntries?: number; maxMs?: number; now?: () => number; at?: (point: MeasurePoint, path: string) => void; platform?: string } = {}): Promise<OutsideMeasure> {
  const maxEntries = limits.maxEntries ?? MEASURE_MAX_ENTRIES, clock = limits.now ?? Date.now, deadline = clock() + (limits.maxMs ?? MEASURE_MAX_MS);
  let bytes = 0, entries = 0, complete = true;
  const spent = (): boolean => entries >= maxEntries || clock() > deadline;
  type Id = { dev: number; ino: number };
  const same = (a: Id, b: Id): boolean => a.dev === b.dev && a.ino === b.ino;
  const dirFlags = constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0);
  const fileFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const none: OutsideMeasure = { complete: false };
  if ((limits.platform ?? process.platform) !== "linux") return { ...none, unsupported: true };
  const rootReal = await realpath(root).catch(() => null);
  const rootStat = rootReal ? await lstat(rootReal).catch(() => null) : null;
  const direct = await lstat(root).catch(() => null);
  if (!rootReal || !rootStat?.isDirectory() || !direct?.isDirectory() || !same(direct, rootStat)) return none;
  const rootId: Id = { dev: rootStat.dev, ino: rootStat.ino };
  const via = (handle: FileHandle): string => `/proc/self/fd/${handle.fd}`;

  const measureFile = async (path: string, shown: string): Promise<void> => {
    const stat = await lstat(path).catch(() => null);
    if (!stat?.isFile() || stat.dev !== rootId.dev) { complete = false; return; }
    limits.at?.("before-open-file", shown);
    let handle: FileHandle | undefined;
    try {
      handle = await open(path, fileFlags);
      const opened = await handle.stat();
      if (opened.isFile() && same(stat, opened) && opened.dev === rootId.dev) bytes += opened.size; else complete = false;
    } catch { complete = false; } finally { await handle?.close().catch(() => {}); }
  };
  const walk = async (handle: FileHandle, shown: string, top: boolean): Promise<void> => {
    if (spent()) { complete = false; return; }
    const base = via(handle);
    if (!top) {
      const marker = await lstat(`${base}/.git`).then((stat) => stat, (error: unknown) => (gitCode(error) === "ENOENT" ? undefined : null));
      if (marker === null) { complete = false; return; }
      if (marker?.isDirectory()) return;
    }
    limits.at?.("after-open-dir", shown);
    let listing: Dir | undefined;
    try {
      listing = await opendir(base);
      for await (const item of listing) {
        if (spent()) { complete = false; return; }
        entries += 1;
        if (top && item.name.startsWith(".")) continue;
        const child = `${base}/${item.name}`, childShown = join(shown, item.name);
        if (item.isDirectory()) await measureDir(child, childShown);
        else if (item.isFile()) await measureFile(child, childShown);
        if (!complete) return;
      }
    } catch { complete = false; } finally { await listing?.close().catch(() => {}); }
  };
  const measureDir = async (path: string, shown: string): Promise<void> => {
    const before = await lstat(path).catch(() => null);
    if (!before?.isDirectory() || before.dev !== rootId.dev) { complete = false; return; }
    limits.at?.("before-open-dir", shown);
    let handle: FileHandle | undefined;
    try {
      handle = await open(path, dirFlags);
      const opened = await handle.stat();
      if (!opened.isDirectory() || !same(before, opened) || opened.dev !== rootId.dev) { complete = false; return; }
      await walk(handle, shown, false);
      limits.at?.("after-readdir", shown);
      const after = await lstat(path).catch(() => null);
      if (!after?.isDirectory() || !same(before, after)) complete = false;
    } catch { complete = false; } finally { await handle?.close().catch(() => {}); }
  };

  let rootHandle: FileHandle | undefined;
  try {
    rootHandle = await open(rootReal, dirFlags);
    const opened = await rootHandle.stat();
    if (!opened.isDirectory() || !same(opened, rootId)) return none;
    const probe = await statPath(via(rootHandle)).catch(() => null);
    if (!probe || !same(probe, opened)) return { ...none, unsupported: true };
    await walk(rootHandle, rootReal, true);
    limits.at?.("end", rootReal);
    for (const path of new Set([root, rootReal])) {
      const last = await lstat(path).catch(() => null);
      if (!last?.isDirectory() || !same(last, rootId)) complete = false;
    }
    return complete ? { complete, bytes } : { complete };
  } catch { return none; } finally { await rootHandle?.close().catch(() => {}); }
}

export async function pruneTaskWorkspaces(deps: PruneDeps): Promise<PruneResult> {
  const now = deps.now ?? Date.now, idleMs = deps.idleMs ?? IDLE_MS;
  const result: PruneResult = { removed: [], kept: [], freedBytes: 0 };
  const root = realpathSync(deps.root);
  const idleEnough = (state: PruneThread, cloneAge: number): boolean => state.archived || now() - (state.activityAt ?? cloneAge) >= idleMs;
  const check = deps.origin ?? publicHttpsOrigin(), openEgress = deps.egress ?? openPublicEgress;
  const staging = serverStaging(root);
  await sweepRemovals(root);
  await sweepStaging(staging, now());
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
          const facts = await assertSafe(clone, check, openEgress, staging);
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
          if (!await unchanged(trash, facts, staging)) {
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
async function holdsSavedWork(dir: string, entry: PrunedClone, threadFolder: string): Promise<boolean> {
  try {
    const staging = threadStaging(threadFolder);
    await assertConfig(dir, staging);
    return await withSnapshot(dir, staging, false, async (snap) => {
      await inSnapshot(snap, ["merge-base", "--is-ancestor", entry.head, "HEAD"]);
      for (const ref of entry.refs ?? []) await inSnapshot(snap, ["cat-file", "-e", ref.sha]);
      return true;
    });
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

const UNREACHABLE = "The remote cannot be reached now.";

/** Clones the saved origin again and proves the exact saved commit and refs are back. Never returns a clone at another commit. */
export async function restorePrunedClone(threadFolder: string, entry: PrunedClone, check: OriginCheck = publicHttpsOrigin(), openEgress: OpenEgress = openPublicEgress): Promise<string> {
  const folder = resolve(threadFolder), dest = resolve(folder, entry.path);
  checkedDestination(folder, entry);
  const reach = await check(entry.origin);
  if ("refused" in reach) throw new Error(reach.refused === "origin-not-https" || reach.refused === "origin-not-public" ? "The saved origin is not allowed." : UNREACHABLE);
  if (existsSync(dest)) throw new Error("The clone folder already exists.");
  if ((entry.refs ?? []).some((ref) => !/^refs\/(heads|tags)\/[^\s]+$/.test(ref.name) || ref.name.includes("..") || !/^[0-9a-f]{40,64}$/.test(ref.sha)) || !/^[0-9a-f]{40,64}$/.test(entry.head)) throw new Error("A saved commit or ref is not valid.");
  const realFolder = realpathSync(folder);
  if (!within(realFolder, realpathSync(nearestExisting(dirname(dest))))) throw new Error("The saved clone path is outside the thread folder.");
  // The clone is made and checked where a bot cannot write, and moves into the thread folder only when it is complete.
  const staging = threadStaging(folder), stage = join(staging, randomUUID());
  const egress = await openEgress().catch(() => { throw new Error(UNREACHABLE); });
  try {
    mkdirSync(staging, { recursive: true, mode: 0o700 });
    await throughGate(egress, entry.origin, (gate) => git(staging, [...gate, ...reach.git, "clone", "-q", "--template=", "--no-recurse-submodules", entry.origin, stage], transportOf(entry.origin)));
    await git(stage, ["cat-file", "-e", `${entry.head}^{commit}`]);
    if (entry.branch) await git(stage, ["checkout", "-q", "-B", entry.branch, entry.head]);
    else await git(stage, ["checkout", "-q", "--detach", entry.head]);
    if ((await git(stage, ["rev-parse", "HEAD"])).trim() !== entry.head) throw new Error("The restored clone is at another commit.");
    for (const ref of entry.refs ?? []) {
      await git(stage, ["cat-file", "-e", ref.sha]);
      await git(stage, ["update-ref", ref.name, ref.sha]);
    }
    mkdirSync(dirname(dest), { recursive: true });
    if (!within(realFolder, realpathSync(dirname(dest))) || lstatSync(dest, { throwIfNoEntry: false })) throw new Error("The saved clone path is outside the thread folder.");
    renameSync(stage, dest);
    return dest;
  } catch (error) {
    await rm(stage, { recursive: true, force: true }).catch(() => {});
    if (error instanceof Bypassed) throw new Error(UNREACHABLE);
    throw new Error(`The saved commit is not available from the remote: ${(error instanceof Error ? error.message.split("\n")[0] : String(error)).replace(/\/\/[^\s/@]+@/g, "//")}`);
  } finally {
    await egress.close().catch(() => {});
  }
}

/** Brings back every clone that was pruned from this thread folder. An entry leaves the manifest only after its clone is verified. */
export function restorePrunedClones(threadFolder: string, check: OriginCheck = publicHttpsOrigin(), openEgress: OpenEgress = openPublicEgress): Promise<RestoreResult> {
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
        if (await holdsSavedWork(dest, entry, folder)) continue;
        left.push(entry);
        result.failed.push({ path: entry.path, reason: "A folder is there now, but it does not hold the saved work." });
        continue;
      }
      try { result.restored.push(await restorePrunedClone(folder, entry, check, openEgress)); }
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
      const outside = await measureOutsideClones(deps.root).catch(() => null);
      const outsideNote = !outside ? "" : outside.complete ? `, outside clones ${Math.round(outside.bytes / 2 ** 20)} MiB when scanned` : outside.unsupported ? ", outside clones not measured here" : ", outside clones not fully measured";
      log(`task workspaces: removed ${result.removed.length} clone(s), ${summarizeKept(result.kept)}, freed ${Math.round(result.freedBytes / 2 ** 20)} MiB${outsideNote}${low ? " (low disk)" : ""}`);
    } catch (error) {
      log(`task workspaces: prune failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally { running = false; }
  };
  const first = setTimeout(() => void tick(), 120_000), timer = setInterval(() => void tick(), 30 * 60_000);
  first.unref(); timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}
