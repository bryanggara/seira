import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { diskIsLow, noteWorkspaceUse, pruneTaskWorkspaces, restorePrunedClone, restorePrunedClones, prunedManifest, type PruneThread } from "./workspace-prune.ts";

const DAY = 86_400_000;
const ANY = /./; // the test remote is a local folder; the default accepts https only
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

let base: string, root: string, origin: string;

function clone(thread: string, name = "repo", bot = "bot1"): string {
  const dir = join(root, bot, thread, name);
  mkdirSync(join(root, bot, thread), { recursive: true });
  git(base, "clone", "-q", origin, dir);
  return dir;
}

const idle: PruneThread = { busy: false, archived: false, activityAt: 0 };
const run = (threads: Record<string, PruneThread | null>, extra: Partial<Parameters<typeof pruneTaskWorkspaces>[0]> = {}) =>
  pruneTaskWorkspaces({ root, origin: ANY, now: () => 10 * DAY, idleMs: 3 * DAY, thread: (_bot, id) => threads[id] ?? null, ...extra });

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "prune-"));
  root = join(base, "task-workspaces");
  origin = join(base, "origin.git");
  mkdirSync(root);
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  const seed = join(base, "seed");
  git(base, "clone", "-q", origin, seed);
  writeFileSync(join(seed, "a.txt"), "a");
  git(seed, "add", ".");
  git(seed, "commit", "-q", "-m", "one");
  git(seed, "push", "-q", "origin", "HEAD:main");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("pruneTaskWorkspaces", () => {
  it("removes an idle clean pushed clone and writes a manifest first", async () => {
    const dir = clone("t1");
    const head = git(dir, "rev-parse", "HEAD");
    const result = await run({ t1: idle });
    expect(existsSync(dir)).toBe(false);
    expect(result.removed).toEqual([dir]);
    const manifest = JSON.parse(readFileSync(prunedManifest(join(root, "bot1", "t1")), "utf8"));
    expect(manifest.clones[0]).toMatchObject({ path: "repo", origin, branch: "main", head });
  });

  it("keeps clones of a busy thread, a fresh thread and an unknown thread", async () => {
    const busy = clone("busy"), fresh = clone("fresh"), unknown = clone("unknown");
    await run({ busy: { ...idle, busy: true }, fresh: { busy: false, archived: false, activityAt: 9 * DAY } });
    expect([busy, fresh, unknown].every(existsSync)).toBe(true);
  });

  it("removes a fresh thread's clone once the thread is archived", async () => {
    const dir = clone("a1");
    await run({ a1: { busy: false, archived: true, activityAt: 9 * DAY } });
    expect(existsSync(dir)).toBe(false);
  });

  it("keeps a dirty clone, an untracked file and a staged file", async () => {
    const dirty = clone("d1"), untracked = clone("d2"), staged = clone("d3");
    writeFileSync(join(dirty, "a.txt"), "changed");
    writeFileSync(join(untracked, "new.txt"), "x");
    writeFileSync(join(staged, "s.txt"), "x");
    git(staged, "add", "s.txt");
    await run({ d1: idle, d2: idle, d3: idle });
    expect([dirty, untracked, staged].every(existsSync)).toBe(true);
  });

  it("keeps a clone with an unpushed commit on a branch, on HEAD or on a tag", async () => {
    const branch = clone("u1"), detached = clone("u2"), tagged = clone("u3");
    for (const dir of [branch, detached, tagged]) {
      if (dir === detached) git(dir, "checkout", "-q", "--detach");
      writeFileSync(join(dir, "n.txt"), dir);
      git(dir, "add", ".");
      git(dir, "commit", "-q", "-m", "local");
    }
    git(tagged, "tag", "keep");
    git(tagged, "reset", "-q", "--hard", "origin/main");
    await run({ u1: idle, u2: idle, u3: idle });
    expect([branch, detached, tagged].every(existsSync)).toBe(true);
  });

  it("keeps a clone with a stash entry or an extra worktree", async () => {
    const stash = clone("s1"), tree = clone("s2");
    writeFileSync(join(stash, "a.txt"), "wip");
    git(stash, "stash");
    git(tree, "worktree", "add", "-q", join(base, "wt"), "-b", "side");
    await run({ s1: idle, s2: idle });
    expect([stash, tree].every(existsSync)).toBe(true);
  });

  it("keeps a clone without an origin url", async () => {
    const dir = clone("n1");
    git(dir, "remote", "remove", "origin");
    await run({ n1: idle });
    expect(existsSync(dir)).toBe(true);
  });

  it("keeps every clone that holds an ignored file, even in a build folder", async () => {
    const build = clone("i1"), env = clone("i2");
    for (const dir of [build, env]) { writeFileSync(join(dir, ".gitignore"), "node_modules\n.env\n"); git(dir, "add", "."); git(dir, "commit", "-q", "-m", "ig"); git(dir, "push", "-q", "origin", "HEAD:main"); }
    mkdirSync(join(build, "node_modules"));
    writeFileSync(join(build, "node_modules", "patched.js"), "hand edit");
    writeFileSync(join(env, ".env"), "SECRET=1");
    await run({ i1: idle, i2: idle });
    expect(existsSync(build)).toBe(true);
    expect(existsSync(env)).toBe(true);
  });

  it("keeps a clone whose commit the remote no longer holds, even if the tracking ref still shows it", async () => {
    const dir = clone("f1");
    git(dir, "checkout", "-q", "-b", "feat");
    writeFileSync(join(dir, "f.txt"), "f");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "feat");
    git(dir, "push", "-q", "origin", "feat");
    git(dir, "checkout", "-q", "main");
    git(origin, "branch", "-D", "feat");
    await run({ f1: idle });
    expect(existsSync(dir)).toBe(true);
  });

  it("keeps a clone when the remote cannot be reached", async () => {
    const dir = clone("g1");
    renameSync(origin, `${origin}.gone`);
    await run({ g1: idle });
    expect(existsSync(dir)).toBe(true);
  });

  it("keeps the clone when the thread is used, or becomes active again, during the checks", async () => {
    const used = clone("w1"), woke = clone("w2");
    let calls = 0;
    await pruneTaskWorkspaces({ root, origin: ANY, now: () => 10 * DAY, idleMs: 3 * DAY, thread: (_b, id) => { if (id === "w1" && ++calls > 1) noteWorkspaceUse("bot1", "w1"); return id === "w2" && ++calls > 1 ? { busy: false, archived: false, activityAt: 10 * DAY } : idle; } });
    expect(existsSync(used)).toBe(true);
    expect(existsSync(woke)).toBe(true);
  });

  it("leaves no half-removed folder behind", async () => {
    clone("z1");
    await run({ z1: idle });
    expect(readdirSync(join(root, "bot1", "z1"))).toEqual([]);
    expect(existsSync(prunedManifest(join(root, "bot1", "z1")))).toBe(true);
  });

  it("finds clones up to three levels deep and never follows a symlink or removes the thread folder", async () => {
    const deep = join(root, "bot1", "deep", "a", "b");
    mkdirSync(join(root, "bot1", "deep", "a"), { recursive: true });
    git(base, "clone", "-q", origin, deep);
    const outside = join(base, "outside");
    git(base, "clone", "-q", origin, outside);
    mkdirSync(join(root, "bot1", "link"), { recursive: true });
    symlinkSync(outside, join(root, "bot1", "link", "repo"));
    await run({ deep: idle, link: idle });
    expect(existsSync(deep)).toBe(false);
    expect(existsSync(join(root, "bot1", "deep"))).toBe(true);
    expect(existsSync(outside)).toBe(true);
  });

  it("keeps the clone when the busy check flips before the delete", async () => {
    const dir = clone("r1");
    let calls = 0;
    await pruneTaskWorkspaces({ root, origin: ANY, now: () => 10 * DAY, idleMs: 3 * DAY, thread: () => ({ busy: ++calls > 1, archived: false, activityAt: 0 }) });
    expect(existsSync(dir)).toBe(true);
  });

  it("keeps the clone when the manifest cannot be written", async () => {
    const dir = clone("m1");
    mkdirSync(prunedManifest(join(root, "bot1", "m1")), { recursive: true });
    await run({ m1: idle });
    expect(existsSync(dir)).toBe(true);
  });

  it("uses the clone's own age for a thread the store does not know", async () => {
    const old = clone("o1"), young = clone("o2");
    for (const [dir, days] of [[old, 5], [young, 1]] as const) utimesSync(join(dir, ".git"), (Date.now() - days * DAY) / 1000, (Date.now() - days * DAY) / 1000);
    await run({ o1: { busy: false, archived: false, activityAt: null }, o2: { busy: false, archived: false, activityAt: null } }, { now: () => Date.now() });
    expect(existsSync(old)).toBe(false);
    expect(existsSync(young)).toBe(true);
  });

  it("reports freed bytes and kept reasons", async () => {
    clone("k1");
    const dirty = clone("k2");
    writeFileSync(join(dirty, "a.txt"), "changed");
    const result = await run({ k1: idle, k2: idle });
    expect(result.freedBytes).toBeGreaterThan(0);
    expect(result.kept).toEqual([{ path: dirty, reason: "dirty" }]);
  });
});

describe("restorePrunedClone", () => {
  it("brings the clone back at the saved branch and HEAD", async () => {
    const dir = clone("x1");
    const head = git(dir, "rev-parse", "HEAD");
    await run({ x1: idle });
    const manifest = JSON.parse(readFileSync(prunedManifest(join(root, "bot1", "x1")), "utf8"));
    await restorePrunedClone(join(root, "bot1", "x1"), manifest.clones[0], ANY);
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
    expect(git(dir, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  });

  it("brings back local branches and tags at their saved commits", async () => {
    const dir = clone("x3");
    git(dir, "branch", "side");
    git(dir, "tag", "mark");
    const side = git(dir, "rev-parse", "side");
    await run({ x3: idle });
    await restorePrunedClones(join(root, "bot1", "x3"), ANY);
    expect(git(dir, "rev-parse", "side")).toBe(side);
    expect(git(dir, "rev-parse", "mark^{commit}")).toBe(side);
  });

  it("restores every clone of a thread and clears the manifest", async () => {
    const dir = clone("x4");
    await run({ x4: idle });
    const result = await restorePrunedClones(join(root, "bot1", "x4"), ANY);
    expect(result).toEqual({ restored: [dir], failed: [] });
    expect(existsSync(prunedManifest(join(root, "bot1", "x4")))).toBe(false);
  });

  it("does not report success when the saved commit is gone, and keeps the manifest entry", async () => {
    const dir = clone("x5");
    await run({ x5: idle });
    rmSync(origin, { recursive: true, force: true });
    const result = await restorePrunedClones(join(root, "bot1", "x5"), ANY);
    expect(result.restored).toEqual([]);
    expect(result.failed).toHaveLength(1);
    expect(existsSync(dir)).toBe(false);
    expect(JSON.parse(readFileSync(prunedManifest(join(root, "bot1", "x5")), "utf8")).clones).toHaveLength(1);
  });

  it("fails instead of returning a clone at another commit", async () => {
    const dir = clone("x6");
    const head = git(dir, "rev-parse", "HEAD");
    await run({ x6: idle });
    const manifest = JSON.parse(readFileSync(prunedManifest(join(root, "bot1", "x6")), "utf8"));
    await expect(restorePrunedClone(join(root, "bot1", "x6"), { ...manifest.clones[0], head: head.replace(/.$/, head.endsWith("0") ? "1" : "0") }, ANY)).rejects.toThrow(/not available/);
    expect(existsSync(dir)).toBe(false);
  });

  it("refuses an entry that points outside the thread folder", async () => {
    await expect(restorePrunedClone(join(root, "bot1", "x2"), { path: "../escape", origin, branch: "main", head: "a".repeat(40), prunedAt: 0 }, ANY)).rejects.toThrow();
  });
});

describe("review round 2 guards", () => {
  it("keeps a clone whose commit is only on a second remote", async () => {
    const dir = clone("r1");
    const other = join(base, "other.git");
    git(base, "init", "-q", "--bare", "-b", "main", other);
    writeFileSync(join(dir, "b.txt"), "b");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "two");
    git(dir, "remote", "add", "other", other);
    git(dir, "push", "-q", "other", "HEAD:main");
    await run({ r1: idle });
    expect(existsSync(dir)).toBe(true);
  });

  it("keeps a clone with a local annotated tag that origin lacks, and one with a notes ref", async () => {
    const tagged = clone("r2"), noted = clone("r3");
    git(tagged, "tag", "-a", "-m", "m", "mark");
    git(noted, "notes", "add", "-m", "n", "HEAD");
    const result = await run({ r2: idle, r3: idle });
    expect(existsSync(tagged) && existsSync(noted)).toBe(true);
    expect(result.kept.map((item) => item.reason).sort()).toEqual(["other-refs", "tag-not-on-origin"]);
  });

  it("keeps a clone whose own settings could start a program", async () => {
    const helper = clone("c1"), filter = clone("c2"), include = clone("c3");
    git(helper, "config", "credential.helper", "!touch /tmp/never");
    git(filter, "config", "filter.x.clean", "touch /tmp/never");
    git(include, "config", "include.path", "../elsewhere");
    const result = await run({ c1: idle, c2: idle, c3: idle });
    expect([helper, filter, include].every(existsSync)).toBe(true);
    expect(result.kept.every((item) => item.reason === "clone-settings")).toBe(true);
  });

  it("fetches from an https origin only by default", async () => {
    const dir = clone("h1");
    const result = await run({ h1: idle }, { origin: undefined });
    expect(existsSync(dir)).toBe(true);
    expect(result.kept[0].reason).toBe("origin-not-https");
  });

  it("puts a clone back when it changed after the checks", async () => {
    const dir = clone("g1");
    let calls = 0;
    await run({}, { thread: () => {
      if (++calls === 2) { writeFileSync(join(dir, "late.txt"), "late"); git(dir, "add", "."); git(dir, "commit", "-q", "-m", "late"); }
      return idle;
    } });
    expect(existsSync(join(dir, "late.txt"))).toBe(true);
    expect(readdirSync(join(root, "bot1", "g1")).filter((name) => name.startsWith(".seira-pruning-"))).toEqual([]);
  });

  it("deletes a moved folder only when a record lists it", async () => {
    mkdirSync(join(root, "bot1", "s1", ".seira-pruning-unlisted"), { recursive: true });
    await run({ s1: idle });
    expect(existsSync(join(root, "bot1", "s1", ".seira-pruning-unlisted"))).toBe(true);
  });

  it("keeps the entry when a different folder stands in the clone's place, and says so", async () => {
    const dir = clone("e1");
    await run({ e1: idle });
    mkdirSync(dir);
    writeFileSync(join(dir, "mine.txt"), "mine");
    const result = await restorePrunedClones(join(root, "bot1", "e1"), ANY);
    expect(result.failed).toHaveLength(1);
    expect(JSON.parse(readFileSync(prunedManifest(join(root, "bot1", "e1")), "utf8")).clones).toHaveLength(1);
  });

  it("runs no git in a standing folder whose settings or .git link are not plain", async () => {
    const dir = clone("e2");
    await run({ e2: idle });
    git(base, "clone", "-q", origin, dir);
    git(dir, "config", "credential.helper", "!touch /tmp/never");
    const result = await restorePrunedClones(join(root, "bot1", "e2"), ANY);
    expect(result.failed).toHaveLength(1);
    writeFileSync(join(dir, ".git", "commondir"), "../x");
    expect((await restorePrunedClones(join(root, "bot1", "e2"), ANY)).failed).toHaveLength(1);
  });

  it("runs no git in a standing destination outside the thread folder, and keeps the entry", async () => {
    const dir = clone("o9");
    await run({ o9: idle });
    const outside = join(base, "elsewhere");
    git(base, "clone", "-q", origin, outside);
    symlinkSync(outside, dir);
    const result = await restorePrunedClones(join(root, "bot1", "o9"), ANY);
    expect(result.failed).toHaveLength(1);
    expect(JSON.parse(readFileSync(prunedManifest(join(root, "bot1", "o9")), "utf8")).clones).toHaveLength(1);
  });

  it("makes no folder through a symlink that leaves the thread folder", async () => {
    mkdirSync(join(root, "bot1", "l1"), { recursive: true });
    const outside = join(base, "outside");
    mkdirSync(outside);
    symlinkSync(outside, join(root, "bot1", "l1", "link"));
    await expect(restorePrunedClone(join(root, "bot1", "l1"), { path: "link/deep/repo", origin, branch: "main", head: "a".repeat(40), prunedAt: 0 }, ANY)).rejects.toThrow(/outside/);
    expect(readdirSync(outside)).toEqual([]);
  });
});

describe("diskIsLow", () => {
  it("is low below 15 percent or 5 GiB free", () => {
    const stats = (free: number, total: number) => () => ({ bsize: 1, bavail: free, blocks: total });
    expect(diskIsLow(root, stats(10, 100))).toBe(true);
    expect(diskIsLow(root, stats(40 * 2 ** 30, 100 * 2 ** 30))).toBe(false);
    expect(diskIsLow(root, stats(4 * 2 ** 30, 100 * 2 ** 30))).toBe(true);
  });
});
