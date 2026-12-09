import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { diskIsLow, measureOutsideClones, noteWorkspaceUse, openPublicEgress, pruneTaskWorkspaces, publicHttpsOrigin, restorePrunedClone, restorePrunedClones, prunedManifest, summarizeKept, throughGate, type OpenEgress, type OriginCheck, type PruneThread } from "./workspace-prune.ts";

const DAY = 86_400_000;
const ANY: OriginCheck = async () => ({ git: [] }); // the test remote is a local folder; the default accepts public https only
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
    const build = clone("i1");
    writeFileSync(join(build, ".gitignore"), "node_modules\n.env\n");
    git(build, "add", ".");
    git(build, "commit", "-q", "-m", "ig");
    git(build, "push", "-q", "origin", "HEAD:main");
    const env = clone("i2");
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

describe("summarizeKept", () => {
  it("counts each keep reason, largest first", () => {
    const kept = [..."aabbbc"].map((letter, index) => ({ path: `p${index}`, reason: { a: "dirty", b: "ignored-files", c: "unpushed" }[letter]! }));
    expect(summarizeKept(kept)).toBe("kept 6 (ignored-files 3, dirty 2, unpushed 1)");
    expect(summarizeKept([])).toBe("kept 0");
  });
});

describe.skipIf(process.platform !== "linux")("measureOutsideClones", () => {
  it("counts bytes outside clones, leaves every file in place and skips a clone and a symlink", async () => {
    const dir = clone("m1");
    const loose = join(root, "bot1", "m1", "review");
    mkdirSync(join(loose, "deep"), { recursive: true });
    writeFileSync(join(loose, "deep", "x.bin"), Buffer.alloc(1000));
    writeFileSync(join(root, "bot1", "m1", "note.txt"), Buffer.alloc(500));
    const outside = join(base, "elsewhere");
    mkdirSync(outside);
    writeFileSync(join(outside, "big.bin"), Buffer.alloc(100_000));
    symlinkSync(outside, join(loose, "link"));
    const measured = await measureOutsideClones(root);
    expect(measured.complete).toBe(true);
    expect(measured.complete && measured.bytes).toBeGreaterThanOrEqual(1500);
    expect(measured.complete && measured.bytes).toBeLessThan(50_000);
    expect(existsSync(join(loose, "deep", "x.bin"))).toBe(true);
    expect(existsSync(join(dir, ".git"))).toBe(true);
  });

  it("does not walk a symlinked root or a symlinked folder", async () => {
    const real = join(base, "real-root");
    mkdirSync(join(real, "bot", "t"), { recursive: true });
    writeFileSync(join(real, "bot", "t", "a.bin"), Buffer.alloc(3000));
    const linked = join(base, "linked-root");
    symlinkSync(real, linked);
    expect(await measureOutsideClones(linked)).toEqual({ complete: false });
    symlinkSync(join(real, "bot"), join(root, "bot-link"));
    expect(await measureOutsideClones(root)).toEqual({ bytes: 0, complete: true });
  });

  it.skipIf(process.getuid?.() === 0)("marks the result partial when a folder cannot be read", async () => {
    const hidden = join(root, "bot1", "m3", "locked");
    mkdirSync(hidden, { recursive: true });
    writeFileSync(join(root, "bot1", "m3", "seen.bin"), Buffer.alloc(700));
    chmodSync(hidden, 0o000);
    try {
      const measured = await measureOutsideClones(root);
      expect(measured).toEqual({ complete: false });
    } finally { chmodSync(hidden, 0o700); }
  });

  it.each(["before-open-dir", "after-open-dir", "after-readdir", "before-open-file", "end"] as const)("marks the result partial and counts nothing outside the root when the target is swapped for a link at %s", async (point) => {
    const folder = join(root, "bot1", "m6");
    const file = join(folder, "a.bin");
    mkdirSync(folder, { recursive: true });
    writeFileSync(file, Buffer.alloc(900));
    const sentinel = join(base, "sentinel");
    mkdirSync(sentinel);
    writeFileSync(join(sentinel, "big.bin"), Buffer.alloc(60_000));
    const swap = (): void => {
      if (point === "before-open-file") { rmSync(file); symlinkSync(join(sentinel, "big.bin"), file); }
      else if (point === "end") { renameSync(root, join(base, "moved")); symlinkSync(sentinel, root); }
      else if (point === "after-open-dir") { renameSync(folder, join(base, "aside")); symlinkSync(sentinel, folder); }
      else { rmSync(folder, { recursive: true }); symlinkSync(sentinel, folder); }
    };
    let swapped = false;
    const measured = await measureOutsideClones(root, { at: (at, path) => {
      if (swapped || at !== point || (point !== "end" && path !== (point === "before-open-file" ? file : folder))) return;
      swapped = true;
      swap();
    } });
    expect(swapped).toBe(true);
    expect(measured).toEqual({ complete: false });
  });

  it("marks the result partial when the root is replaced by another folder during the walk", async () => {
    mkdirSync(join(root, "bot1", "m8"), { recursive: true });
    writeFileSync(join(root, "bot1", "m8", "a.bin"), Buffer.alloc(100));
    const measured = await measureOutsideClones(root, { at: (at) => {
      if (at !== "end") return;
      renameSync(root, join(base, "moved"));
      mkdirSync(root);
    } });
    expect(measured).toEqual({ complete: false });
  });

  it("reads the folder it opened, not a path that was swapped for a link after the open", async () => {
    const folder = join(root, "bot1", "m9");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "a.bin"), Buffer.alloc(300));
    const sentinel = join(base, "sentinel");
    mkdirSync(sentinel);
    writeFileSync(join(sentinel, "big.bin"), Buffer.alloc(60_000));
    const measured = await measureOutsideClones(root, { at: (at, path) => {
      if (at !== "after-open-dir" || path !== folder) return;
      renameSync(folder, join(base, "aside"));
      symlinkSync(sentinel, folder);
    } });
    expect(measured).toEqual({ complete: false });
  });

  it("stops at the time budget after the first entry", async () => {
    mkdirSync(join(root, "bot1", "m4"), { recursive: true });
    for (let i = 0; i < 5; i++) writeFileSync(join(root, "bot1", "m4", `f${i}`), "xy");
    let ticks = 0;
    const measured = await measureOutsideClones(root, { maxMs: 0, now: () => (ticks++ < 2 ? 0 : 1) });
    expect(measured).toEqual({ complete: false });
  });

  it("stops inside one wide folder at the entry limit and gives no value", async () => {
    mkdirSync(join(root, "bot1", "m5"), { recursive: true });
    for (let i = 0; i < 50; i++) writeFileSync(join(root, "bot1", "m5", `f${i}`), "xy");
    const measured = await measureOutsideClones(root, { maxEntries: 7 });
    expect(measured).toEqual({ complete: false });
  });

  it("stops at the entry limit and says the number is partial", async () => {
    mkdirSync(join(root, "bot1", "m2"), { recursive: true });
    for (let i = 0; i < 10; i++) writeFileSync(join(root, "bot1", "m2", `f${i}`), "x");
    const measured = await measureOutsideClones(root, { maxEntries: 5 });
    expect(measured).toEqual({ complete: false });
  });
});

describe("measureOutsideClones on a platform without handle paths", () => {
  it.each(["darwin", "win32"])("measures nothing on %s and says so", async (platform) => {
    mkdirSync(join(root, "bot1", "m1"), { recursive: true });
    writeFileSync(join(root, "bot1", "m1", "a.bin"), Buffer.alloc(500));
    expect(await measureOutsideClones(root, { platform })).toEqual({ complete: false, unsupported: true });
  });

  it.skipIf(process.platform !== "linux")("measures on linux and does not call itself unsupported", async () => {
    mkdirSync(join(root, "bot1", "m1"), { recursive: true });
    writeFileSync(join(root, "bot1", "m1", "a.bin"), Buffer.alloc(500));
    const measured = await measureOutsideClones(root);
    expect(measured).toEqual({ complete: true, bytes: 500 });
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

  it("keeps a clone whose settings hold a second origin url", async () => {
    const dir = clone("h2");
    git(dir, "config", "--add", "remote.origin.url", "https://example.com/other.git");
    const result = await run({ h2: idle });
    expect(existsSync(dir)).toBe(true);
    expect(result.kept[0].reason).toBe("clone-settings");
  });

  it("asks the origin check before it fetches, and gives git the settings the check returns", async () => {
    const refused = clone("p1"), pinned = clone("p2");
    const seen: string[] = [];
    const check: OriginCheck = async (url) => { seen.push(url); return seen.length === 1 ? { refused: "origin-not-public" } : { git: ["-c", `url.${join(base, "missing.git")}.insteadOf=${origin}`] }; };
    const result = await run({ p1: idle, p2: idle }, { origin: check });
    expect([refused, pinned].every(existsSync)).toBe(true);
    expect(seen).toEqual([origin, origin]);
    expect(result.kept.map((item) => item.reason).sort()).toEqual(["origin-not-public", "remote-unreachable"]);
  });

  it("fetches the url it checked, not one written into the clone after the check", async () => {
    const dir = clone("p4");
    const check: OriginCheck = async () => { git(dir, "config", "remote.origin.url", join(base, "missing.git")); return { git: [] }; };
    const result = await run({ p4: idle }, { origin: check });
    expect(existsSync(dir)).toBe(true);
    expect(result.kept[0].reason).toBe("changed-during-check");
  });

  it("fetches into a folder of its own and leaves nothing there", async () => {
    const kept = clone("p5"), removed = clone("p6");
    writeFileSync(join(kept, "n.txt"), "n");
    git(kept, "add", ".");
    git(kept, "commit", "-q", "-m", "local");
    const before = git(kept, "for-each-ref", "refs/remotes");
    const result = await run({ p5: idle, p6: idle });
    expect(result.kept.map((item) => item.reason)).toEqual(["unpushed"]);
    expect(result.removed).toEqual([removed]);
    expect(git(kept, "for-each-ref", "refs/remotes")).toBe(before);
    expect(readdirSync(join(root, ".pruned", ".staging"))).toEqual([]);
    await restorePrunedClones(join(root, "bot1", "p6"), ANY);
    expect(existsSync(join(removed, ".git"))).toBe(true);
    expect(readdirSync(join(root, ".pruned", ".staging"))).toEqual([]);
  });

  it("restores only from an origin the check allows, with the settings it returns", async () => {
    const dir = clone("p3");
    await run({ p3: idle });
    const entry = JSON.parse(readFileSync(prunedManifest(join(root, "bot1", "p3")), "utf8")).clones[0];
    await expect(restorePrunedClone(join(root, "bot1", "p3"), entry, async () => ({ refused: "origin-not-public" }))).rejects.toThrow(/not allowed/);
    await expect(restorePrunedClone(join(root, "bot1", "p3"), entry, async () => ({ git: ["-c", `url.${join(base, "missing.git")}.insteadOf=${origin}`] }))).rejects.toThrow(/not available/);
    await expect(restorePrunedClone(join(root, "bot1", "p3"), { ...entry, origin: "https://169.254.169.254/latest.git" })).rejects.toThrow(/not allowed/);
    expect(existsSync(dir)).toBe(false);
    expect(readdirSync(join(root, ".pruned", ".staging"))).toEqual([]);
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

  it("sends git only through the egress gate, which refuses a local address when git connects", async () => {
    let hits = 0;
    const listener = createServer((socket) => { hits += 1; socket.destroy(); });
    await new Promise<void>((done) => listener.listen(0, "127.0.0.1", done));
    const local = `https://127.0.0.1:${(listener.address() as AddressInfo).port}/x.git`;
    // An environment proxy or NO_PROXY would carry git to the listener if git read them.
    const names = ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy"];
    const saved = names.map((name) => [name, process.env[name]] as const);
    for (const name of names) process.env[name] = name.toLowerCase().startsWith("no_") ? "*" : local.replace("https:", "http:");
    let gated = 0;
    const counted: OpenEgress = async () => {
      const egress = await openPublicEgress();
      return { ...egress, close: async () => { gated += egress.connections(); await egress.close(); } };
    };
    try {
      const dir = clone("q1");
      git(dir, "config", "remote.origin.url", local);
      // ANY skips the early check, so only the gate stands between git and the listener.
      const result = await run({ q1: idle }, { egress: counted });
      expect(existsSync(dir)).toBe(true);
      expect(result.kept[0].reason).toBe("remote-unreachable");
      mkdirSync(join(root, "bot1", "q2"), { recursive: true });
      await expect(restorePrunedClone(join(root, "bot1", "q2"), { path: "repo", origin: local, branch: "main", head: "a".repeat(40), prunedAt: 0 }, ANY, counted)).rejects.toThrow(/not available/);
      expect(gated).toBeGreaterThanOrEqual(2);
      expect(hits).toBe(0);
    } finally {
      for (const [name, value] of saved) if (value === undefined) delete process.env[name]; else process.env[name] = value;
      await new Promise((done) => listener.close(done));
    }
  });

  it("keeps the clone when git would leave the gate for another transport, or the gate cannot open", async () => {
    const around = clone("q3"), closed = clone("q4");
    for (const dir of [around, closed]) git(dir, "config", "remote.origin.url", "https://example.com/x.git");
    // Rewrites the https url to the local test remote. An https command may use https alone, so git refuses the rewrite.
    const bypass: OpenEgress = async () => ({ git: ["-c", `url.${origin}.insteadOf=https://example.com/x.git`], connections: () => 0, close: async () => {} });
    const broken: OpenEgress = async () => { throw new Error("no port"); };
    expect((await run({ q3: idle }, { egress: bypass })).kept[0].reason).toBe("remote-unreachable");
    expect((await run({ q4: idle }, { egress: broken })).kept[0].reason).toBe("egress-unavailable");
    expect([around, closed].every(existsSync)).toBe(true);
    const entry = { path: "again", origin: "https://example.com/x.git", branch: "main", head: git(around, "rev-parse", "HEAD"), prunedAt: 0 };
    await expect(restorePrunedClone(join(root, "bot1", "q3"), entry, ANY, bypass)).rejects.toThrow(/not available/);
    await expect(restorePrunedClone(join(root, "bot1", "q3"), entry, ANY, broken)).rejects.toThrow(/cannot be reached/);
    expect(existsSync(join(root, "bot1", "q3", "again"))).toBe(false);
    expect(readdirSync(join(root, ".pruned", ".staging"))).toEqual([]);
  });

  it("fails an https command that the gate did not see, as a second signal", async () => {
    let count = 0;
    const egress = { git: ["-c", "http.proxy=socks5h://127.0.0.1:9"], connections: () => count, close: async () => {} };
    await expect(throughGate(egress, "https://example.com/x.git", async () => "out")).rejects.toThrow();
    await expect(throughGate(egress, "https://example.com/x.git", async (gate) => { count += 1; return gate; })).resolves.toEqual(egress.git);
    await expect(throughGate(egress, join(base, "origin.git"), async () => "local")).resolves.toBe("local");
  });

  it("keeps a clone with a submodule, or with settings that ask for a lazy fetch or a background job", async () => {
    const sub = clone("m2");
    git(sub, "update-index", "--add", "--cacheinfo", `160000,${git(sub, "rev-parse", "HEAD")},vendor`);
    git(sub, "commit", "-q", "-m", "sub");
    git(sub, "push", "-q", "origin", "HEAD:main");
    const lazy = clone("m3"), job = clone("m4"), watch = clone("m5");
    git(lazy, "config", "remote.origin.promisor", "true");
    git(job, "config", "maintenance.auto", "true");
    git(watch, "config", "core.fsmonitor", "true");
    const result = await run({ m2: idle, m3: idle, m4: idle, m5: idle });
    expect([sub, lazy, job, watch].every(existsSync)).toBe(true);
    expect(result.kept.map((item) => item.reason).sort()).toEqual(["clone-settings", "clone-settings", "clone-settings", "submodules"]);
  });

  it("keeps a clone whose git files are a pipe, and does not wait on it", async () => {
    const dir = clone("m6");
    rmSync(join(dir, ".git", "packed-refs"), { force: true });
    execFileSync("mkfifo", [join(dir, ".git", "packed-refs")]);
    const result = await run({ m6: idle });
    expect(existsSync(dir)).toBe(true);
    expect(result.kept[0].reason).toBe("clone-settings");
  });

  it.skipIf(process.platform === "win32")("runs every git command on a folder the server owns, with one allowed transport", async () => {
    const bin = join(base, "bin"), log = join(base, "git.log");
    mkdirSync(bin);
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    writeFileSync(join(bin, "git"), `#!/bin/sh\nprintf '%s\\t%s\\t%s\\n' "$PWD" "\${GIT_ALLOW_PROTOCOL-unset}" "$*" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      const kept = clone("v1"), gone = clone("v2"), back = clone("v3");
      writeFileSync(join(kept, "n.txt"), "n");
      git(kept, "add", ".");
      git(kept, "commit", "-q", "-m", "local");
      const result = await run({ v1: idle, v2: idle, v3: idle }, { egress: undefined });
      expect(result.kept.map((item) => item.reason)).toEqual(["unpushed"]);
      expect(result.removed.sort()).toEqual([gone, back].sort());
      await restorePrunedClones(join(root, "bot1", "v2"), ANY);
      git(base, "clone", "-q", origin, back);
      await restorePrunedClones(join(root, "bot1", "v3"), ANY);
      expect(existsSync(join(gone, ".git"))).toBe(true);
      expect(existsSync(prunedManifest(join(root, "bot1", "v3")))).toBe(false);
    } finally { process.env.PATH = path; }
    const staging = realpathSync(join(root, ".pruned", ".staging"));
    const ours = readFileSync(log, "utf8").split("\n").filter((line) => line.includes("\t-c core.fsmonitor=false "));
    const network = ours.filter((line) => / (fetch|ls-remote|clone) /.test(line));
    expect(ours.length).toBeGreaterThan(20);
    expect(network.length).toBeGreaterThanOrEqual(5);
    for (const line of ours) {
      const [cwd = "", allow, args = ""] = line.split("\t");
      const repo = / --git-dir (\S+)/.exec(args)?.[1] ?? cwd;
      expect(repo.startsWith(`${staging}/`) || repo === staging, line).toBe(true);
      if (network.includes(line)) {
        expect(allow, line).toBe("file");
        expect(args, line).toContain("http.proxy=socks5h://127.0.0.1:");
      } else expect(allow, line).toBe("none");
    }
  });

  it("refuses a thread folder that links elsewhere, and makes no staging folder there", async () => {
    const real = join(base, "a", "b", "t9");
    mkdirSync(real, { recursive: true });
    mkdirSync(join(root, "bot1"), { recursive: true });
    symlinkSync(real, join(root, "bot1", "t9"));
    const head = git(base, "--git-dir", origin, "rev-parse", "main");
    const entry = { path: "repo", origin, branch: "main", head, prunedAt: 0 };
    await expect(restorePrunedClone(join(root, "bot1", "t9"), entry, ANY)).rejects.toThrow(/outside/);
    git(base, "clone", "-q", origin, join(real, "repo"));
    mkdirSync(join(root, ".pruned", "bot1"), { recursive: true });
    writeFileSync(prunedManifest(join(root, "bot1", "t9")), JSON.stringify({ clones: [entry] }));
    expect((await restorePrunedClones(join(root, "bot1", "t9"), ANY)).failed).toHaveLength(1);
    expect(existsSync(join(base, "a", ".pruned"))).toBe(false);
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

describe("publicHttpsOrigin", () => {
  const dns: Record<string, string[]> = {
    "github.com": ["140.82.112.3", "2606:50c0:8000::153"],
    "git.example.com": ["93.184.215.14"],
    "localhost": ["127.0.0.1", "::1"],
    "intranet.example.com": ["10.1.2.3"],
    "home.example.com": ["192.168.1.20"],
    "office.example.com": ["172.16.4.5"],
    "tailnet.example.com": ["100.101.102.103"],
    "ula.example.com": ["fd12:3456::1"],
    "metadata.example.com": ["169.254.169.254"],
    "linklocal.example.com": ["fe80::1"],
    "zero.example.com": ["0.0.0.0"],
    "nat64.example.com": ["64:ff9b::7f00:1"],
    "mixed.example.com": ["140.82.112.3", "192.168.0.10"],
  };
  const check = publicHttpsOrigin({ resolve: async (host) => dns[host] ?? [] });

  it("allows a public https origin, with https alone and no redirect", async () => {
    const https = { git: ["-c", "protocol.allow=never", "-c", "protocol.https.allow=always", "-c", "http.followRedirects=false"] };
    expect(await check("https://GitHub.com/seira-bot/seira.git")).toEqual(https);
    expect(await check("https://git.example.com:8443/team/repo")).toEqual(https);
    expect(await check("https://140.82.112.3/a/b.git")).toEqual(https);
  });

  it.each([
    "https://user:secret@github.com/a/b.git",
    "https://token@github.com/a/b.git",
    "https://github.com@169.254.169.254/a.git",
    "http://github.com/a/b.git",
    "ssh://git@github.com/a/b.git",
    "git@github.com:a/b.git",
    "file:///srv/repo.git",
    "/srv/repo.git",
    "https://github.com/a/b.git?x=1",
    "https://github.com/a/b%2e.git",
    "https://github.com\\@10.0.0.1/a.git",
    "https://github.com/a/b.git ",
    "https://2130706433/a.git",
    "https://0x7f.1/a.git",
    "https://127.1/a.git",
    "https://010.0.0.1/a.git",
    "https://[::1%25eth0]/a.git",
    "https://github.com:99999/a.git",
    "https://github.com:/a.git",
  ])("refuses %s as not plain https", async (url) => {
    expect(await check(url)).toEqual({ refused: "origin-not-https" });
  });

  it.each([
    "https://localhost/a.git",
    "https://127.0.0.1:8799/a.git",
    "https://[::1]/a.git",
    "https://[::ffff:127.0.0.1]/a.git",
    "https://0.0.0.0/a.git",
    "https://10.0.0.5/a.git",
    "https://172.16.3.4/a.git",
    "https://192.168.1.2/a.git",
    "https://169.254.169.254/latest.git",
    "https://100.100.100.200/a.git",
    "https://[fd00::1]/a.git",
    "https://[fe80::1]/a.git",
    "https://intranet.example.com/a.git",
    "https://home.example.com/a.git",
    "https://office.example.com/a.git",
    "https://tailnet.example.com/a.git",
    "https://ula.example.com/a.git",
    "https://metadata.example.com/a.git",
    "https://linklocal.example.com/a.git",
    "https://zero.example.com/a.git",
    "https://nat64.example.com/a.git",
    "https://mixed.example.com/a.git",
  ])("refuses %s because an address is not public", async (url) => {
    expect(await check(url)).toEqual({ refused: "origin-not-public" });
  });

  it("refuses a name that does not resolve", async () => {
    expect(await check("https://nowhere.example.com/a.git")).toEqual({ refused: "remote-unreachable" });
    expect(await publicHttpsOrigin({ resolve: async () => { throw new Error("ENOTFOUND"); } })("https://github.com/a.git")).toEqual({ refused: "remote-unreachable" });
  });
});
