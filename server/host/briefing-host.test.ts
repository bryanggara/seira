import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { RequestAuth } from "../request-auth.ts";
import { rhythmSystemPrompt } from "../system-prompt.ts";
import { DECK_FILE } from "./briefing-deck.ts";
import { lastWeekdays } from "./rhythm-suggestions.ts";
import { apiMade, createBriefingHost, othersInThread, ownerAuth, ownerConversation, ownerPlace, OWNER_THREADS_FILE, readOwnedThreads, replayOptions, serverOwner, trustedOwnerFile, type OwnerRules, type BriefingPlace, type ConversationFences } from "./briefing-host.ts";
import { RHYTHM_FILE } from "./owner-rhythm.ts";
import { RHYTHM_LINE_MAX, RHYTHM_OFF } from "./rhythm-words.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const AT = Date.parse("2026-11-27T09:30:00Z");
/** What the route and the turn do for one owner message: ask the host, then count at the commit. */
const sent = (host: ReturnType<typeof createBriefingHost>, auth: RequestAuth, threadId: string): void => {
  if (host.ownerAdmits(auth)) host.ownerMessage("bot", threadId, AT);
};
const OWNER = { kind: "loopback", scopes: ["admin", "client"] } as never;

function setup(options: { writeFile?: (path: string, data: string, options: { mode: number }) => void; available?: boolean | (() => boolean); isOwner?: (auth: RequestAuth) => boolean; dir?: string; fenced?: (threadId: string) => boolean } = {}) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), "seira-host-"));
  if (!options.dir) dirs.push(dir);
  let now = Date.parse("2026-11-27T07:00:00Z");
  const brief = {
    timeZone: () => "UTC", nextWakeAt: () => null,
    deckSource: () => ({ now, intro: false, needs: [], meetings: null, emails: [], routines: [] }),
    dismissEmail: () => {}, restoreEmail: () => {}, draftRecords: () => [],
  };
  const host = createBriefingHost({
    dataDir: dir, now: () => now, ...(options.writeFile ? { writeFile: options.writeFile } : {}), available: () => (typeof options.available === "function" ? options.available() : options.available ?? true), isOwner: options.isOwner ?? (() => true), ownerThread: options.fenced ?? ((threadId) => threadId === "own"), brief: () => brief as never,
    routines: () => null, botName: () => "Ada", mainThread: () => undefined, threadBusy: () => false, startTurn: async () => undefined,
  });
  const learn = (days: number) => {
    for (let day = 0; day < days; day += 1) {
      for (let minute = 7 * 60; minute <= 12 * 60; minute += 15) {
        now = Date.parse("2026-11-27T00:00:00Z") + day * 86_400_000 + minute * 60_000;
        host.rhythm.ping("active");
      }
    }
    now = Date.parse("2026-11-27T00:00:00Z") + days * 86_400_000 + 10 * 3_600_000;
  };
  return { host, dir, learn, at: (value: number) => { now = value; } };
}

describe("the briefing host", () => {
  it("tells which conversations are the owner's own", () => {
    const s = setup();
    sent(s.host, OWNER, "own");
    sent(s.host, OWNER, "other");
    expect(s.host.ownerThread("own")).toBe(true);
    expect(s.host.ownerThread("other")).toBe(false);
  });
  it("gives the morning clock of the day it is asked for", () => {
    const s = setup();
    s.learn(6);
    expect(s.host.morningClock("2026-12-07")).toBe("06:45");
    expect(s.host.morningClock()).toBe(s.host.morningClock(s.host.rhythm.today()));
  });
  it("gives no prompt line and a still-learning answer until five days are counted", () => {
    const s = setup();
    s.learn(4);
    expect(s.host.promptLine()).toBe("");
    expect(s.host.toolText()).toContain("Still learning");
    expect(s.host.toolText()).toContain("1 more day");
  });
  it("gives one short line that says what is usual, once five days are counted", () => {
    const s = setup();
    s.learn(6);
    const line = s.host.promptLine();
    expect(line).toContain("usually");
    expect(line.length).toBeLessThanOrEqual(RHYTHM_LINE_MAX);
    expect(s.host.toolText()).toContain(line);
    expect(rhythmSystemPrompt(line)).toBe(`\n\n${line}\n`);
    expect(rhythmSystemPrompt("")).toBe("");
  });
  it("keeps the line the same for the whole local day, even when more is recorded", () => {
    const s = setup();
    s.learn(6);
    const first = s.host.promptLine();
    s.host.rhythm.sent("bot", Date.parse("2026-12-03T10:00:00Z"));
    s.host.rhythm.ping("typing");
    expect(s.host.promptLine()).toBe(first);
  });
  it("times the morning brief from the rhythm once it is learned, and from 08:00 before", () => {
    const s = setup();
    expect(s.host.morningClock()).toBe("08:00");
    s.learn(6);
    expect(s.host.morningClock()).toBe("06:45");
  });
  it("records nothing and says nothing where there is no brief", () => {
    const s = setup({ available: false });
    s.learn(6);
    s.host.rhythm.flush();
    expect(existsSync(join(s.dir, RHYTHM_FILE))).toBe(false);
    expect(s.host.promptLine()).toBe("");
    expect(s.host.toolText()).toBeNull();
    expect(s.host.morningClock()).toBeUndefined();
  });
  it("forgets what it learned, and the line goes with it the next day", () => {
    const s = setup();
    s.learn(6);
    s.host.rhythm.forget();
    expect(s.host.rhythm.view()!.daysCounted).toBe(0);
    s.at(Date.parse("2026-12-04T10:00:00Z"));
    expect(s.host.promptLine()).toBe("");
  });
  it("hands out the owner check of the place as it is, so no other admin passes for the owner", () => {
    const s = setup({ isOwner: (auth) => (auth as unknown as { who?: string }).who === "owner" });
    expect(s.host.isOwner({ who: "owner" } as never)).toBe(true);
    expect(s.host.isOwner({ who: "admin" } as never)).toBe(false);
  });
  it("offers the briefing and the rhythm routes", () => {
    expect(setup().host.routes).toHaveLength(2);
    expect(OWNER).toBeTruthy();
  });
});

describe("the place that keeps a rhythm", () => {
  const own: BriefingPlace = { hosted: false, team: false, cloud: false, personalCloud: false, admins: [] };
  it("is a server of its own, with no sign-in list or one admin named by address, whoever else signs in", () => {
    expect(ownerPlace(own)).toBe(true);
    expect(ownerPlace({ ...own, admins: ["me@example.com"] })).toBe(true);
  });
  it("is not a server with two admins or a domain admin", () => {
    expect(ownerPlace({ ...own, admins: ["a@example.com", "b@example.com"] })).toBe(false);
    expect(ownerPlace({ ...own, admins: ["@example.com"] })).toBe(false);
  });
  it("is a personal Cloud, and not a team's Cloud or a hosted workspace", () => {
    expect(ownerPlace({ ...own, cloud: true, personalCloud: true })).toBe(true);
    expect(ownerPlace({ ...own, cloud: true, personalCloud: false })).toBe(false);
    expect(ownerPlace({ ...own, cloud: true, team: true })).toBe(false);
    expect(ownerPlace({ ...own, hosted: true })).toBe(false);
  });
  it("records nothing and answers 404 on a server with two admins or a domain admin, and records the one owner's ping", async () => {
    const shared = [{ ...own, admins: ["a@example.com", "b@example.com"] }, { ...own, admins: ["@example.com"] }];
    for (const place of shared) {
      const s = setup({ available: ownerPlace(place) });
      s.learn(2);
      s.host.rhythm.flush();
      expect(existsSync(join(s.dir, RHYTHM_FILE))).toBe(false);
      expect(s.host.rhythm.view()).toBeNull();
      const answers: number[] = [];
      await s.host.routes[1]!({ req: {} as never, res: {} as never, url: new URL("http://x/api/rhythm"), path: "/api/rhythm", method: "GET", auth: OWNER, json: ((_res: unknown, status: number) => { answers.push(status); }) as never, readBody: (async () => undefined) as never });
      expect(answers).toEqual([404]);
    }
    const one = setup({ available: ownerPlace({ ...own, admins: ["me@example.com"] }) });
    one.learn(2);
    one.host.rhythm.flush();
    expect(existsSync(join(one.dir, RHYTHM_FILE))).toBe(true);
  });
});

describe("the owner of a server of its own", () => {
  const owner = serverOwner(() => ["me@example.com"]);
  const auth = (session: { email?: string; scopes: string[]; token?: true }) => ({ kind: "session", session, via: "bearer", scopes: session.scopes }) as never;
  it("is the one admin's own session and a paired device of theirs", () => {
    expect(owner.session({ email: "me@example.com", scopes: ["admin", "client"] })).toBe(true);
    expect(owner.session({ scopes: ["admin", "client"] })).toBe(true);
    expect(owner.auth(auth({ email: "Me@Example.com", scopes: ["admin", "client"] }))).toBe(true);
  });
  it("is never a member, a chat-only device, a script token or another address", () => {
    expect(owner.session({ email: "member@example.com", scopes: ["client"] })).toBe(false);
    expect(owner.session({ scopes: ["client"] })).toBe(false);
    expect(owner.session({ scopes: ["client"], token: true })).toBe(false);
    expect(owner.session({ scopes: ["admin", "client"], token: true })).toBe(false);
    expect(owner.session({ email: "other@example.com", scopes: ["admin", "client"] })).toBe(false);
    expect(owner.auth(auth({ email: "member@example.com", scopes: ["client"] }))).toBe(false);
  });
  it("keeps the rhythm with the owner while a member and script tokens also sign in", () => {
    const rules: OwnerRules = { desktopManaged: false, hosted: false, cloud: false, personalCloud: false, cloudOwner: () => false, own: owner.auth };
    expect(ownerAuth(auth({ email: "me@example.com", scopes: ["admin", "client"] }), rules)).toBe(true);
    expect(ownerAuth(auth({ email: "member@example.com", scopes: ["client"] }), rules)).toBe(false);
    expect(ownerAuth(auth({ scopes: ["admin", "client"], token: true }), rules)).toBe(false);
  });
  it("has nobody when the sign-in list names two admins or a domain", () => {
    expect(serverOwner(() => ["a@example.com", "b@example.com"]).session({ email: "a@example.com", scopes: ["admin", "client"] })).toBe(false);
    expect(serverOwner(() => ["@example.com"]).session({ email: "a@example.com", scopes: ["admin", "client"] })).toBe(false);
  });
});

describe("a conversation of the owner's own", () => {
  const open: ConversationFences = { botApi: () => false, outsideDriven: () => false, outsideStaysHere: () => false, confined: () => false, guestDriven: () => false, othersWrote: () => false, cloud: false, cloudOwnerOnly: () => false };
  const ask = (fences: Partial<ConversationFences>) => ownerConversation({ ...open, ...fences })("t");
  it("gets the line and the tool when no fence holds", () => {
    expect(ask({})).toBe(true);
    expect(ask({ cloud: true, cloudOwnerOnly: () => true })).toBe(true);
  });
  it("gets neither in a conversation a webhook or API key drives, one handed off from outside, a read-and-draft run or a guest's turn", () => {
    expect(ask({ botApi: () => true })).toBe(false);
    expect(ask({ outsideDriven: () => true })).toBe(false);
    expect(ask({ outsideStaysHere: () => true })).toBe(false);
    expect(ask({ confined: () => true })).toBe(false);
    expect(ask({ guestDriven: () => true })).toBe(false);
    expect(ask({ othersWrote: () => true })).toBe(false);
    expect(ask({ cloud: true, cloudOwnerOnly: () => false })).toBe(false);
  });
  it("feeds the prompt line, the tool and the sent count from the one check", () => {
    const s = setup();
    s.learn(6);
    sent(s.host, OWNER, "own");
    sent(s.host, OWNER, "webhook");
    const line = (threadId: string) => (s.host.ownerThread(threadId) ? s.host.promptLine() : "");
    expect(line("own")).toContain("usually");
    expect(line("webhook")).toBe("");
  });
});

describe("the owner check", () => {
  const base: OwnerRules = { desktopManaged: true, hosted: false, cloud: false, personalCloud: false, cloudOwner: () => false, own: (auth): auth is Extract<RequestAuth, { kind: "session" }> => auth.kind === "session" };
  const session = (token?: true) => ({ kind: "session", session: { scopes: ["admin"], ...(token ? { token } : {}) }, via: "bearer", scopes: ["admin"] }) as never;
  const loop = (trust: string) => ({ kind: "loopback", trust, scopes: ["admin"] }) as never;
  it("accepts the desktop loopback", () => expect(ownerAuth(loop("owner"), base)).toBe(true));
  it("refuses a headless loopback and a service loopback", () => {
    expect(ownerAuth(loop("owner"), { ...base, desktopManaged: false })).toBe(false);
    expect(ownerAuth(loop("service"), base)).toBe(false);
  });
  it("accepts a personal Cloud owner session and refuses its script token", () => {
    const cloud = { ...base, cloud: true, personalCloud: true, cloudOwner: () => true };
    expect(ownerAuth(session(), cloud)).toBe(true);
    expect(ownerAuth(session(true), cloud)).toBe(false);
  });
  it("refuses a script token in an own home", () => {
    expect(ownerAuth(session(), base)).toBe(true);
    expect(ownerAuth(session(true), base)).toBe(false);
  });
});

describe("the proof that the owner wrote in a conversation", () => {
  const rules: OwnerRules = { desktopManaged: true, hosted: false, cloud: false, personalCloud: false, cloudOwner: () => false, own: (auth): auth is Extract<RequestAuth, { kind: "session" }> => auth.kind === "session" && auth.scopes.includes("admin") };
  const isOwner = (auth: RequestAuth) => ownerAuth(auth, rules);
  const device = { kind: "session", session: { scopes: ["admin", "client"] }, via: "bearer", scopes: ["admin", "client"] } as never;
  const script = { kind: "session", session: { scopes: ["admin", "client"], token: true }, via: "bearer", scopes: ["admin", "client"] } as never;
  const service = { kind: "loopback", trust: "service", scopes: ["admin", "client"] } as never;
  const desktop = { kind: "loopback", trust: "owner", scopes: ["admin", "client"] } as never;
  const fenced = (threadId: string) => threadId === "own";

  it("is missing for a conversation that passes the fences when nobody proved they wrote in it", () => {
    const s = setup({ isOwner, fenced });
    s.learn(6);
    expect(s.host.ownerThread("own")).toBe(false);
  });
  it("comes from a local owner turn and from a paired owner device", () => {
    const s = setup({ isOwner, fenced });
    sent(s.host, desktop, "own");
    expect(s.host.ownerThread("own")).toBe(true);
    const other = setup({ isOwner, fenced });
    sent(other.host, device, "own");
    expect(other.host.ownerThread("own")).toBe(true);
  });
  it("never comes from a script token or a service loopback", () => {
    const s = setup({ isOwner, fenced });
    sent(s.host, script, "own");
    sent(s.host, service, "own");
    expect(s.host.ownerThread("own")).toBe(false);
    expect(existsSync(join(s.dir, OWNER_THREADS_FILE))).toBe(false);
  });
  it("comes from nothing where the place has no briefing", () => {
    const s = setup({ isOwner, fenced, available: false });
    sent(s.host, desktop, "own");
    expect(s.host.ownerThread("own")).toBe(false);
  });
  it("survives a restart, and a fence still refuses it", () => {
    const first = setup({ isOwner, fenced });
    sent(first.host, desktop, "own");
    const again = setup({ isOwner, fenced, dir: first.dir });
    expect(again.host.ownerThread("own")).toBe(true);
    const fenced2 = setup({ isOwner, fenced: () => false, dir: first.dir });
    expect(fenced2.host.ownerThread("own")).toBe(false);
  });
  it("starts empty from an unreadable file", () => {
    const first = setup({ isOwner, fenced });
    writeFileSync(join(first.dir, OWNER_THREADS_FILE), "not json");
    expect(setup({ isOwner, fenced, dir: first.dir }).host.ownerThread("own")).toBe(false);
  });

  it("counts each owner message once, and the first one gives the proof", () => {
    const s = setup({ isOwner, fenced });
    s.host.ownerMessage("bot", "own", AT);
    expect(s.host.ownerThread("own")).toBe(true);
    expect(s.host.rhythm.firsts()).toHaveLength(1);
    s.host.ownerMessage("bot", "own", AT + 60_000, 2);
    s.host.rhythm.flush();
    const saved = JSON.parse(readFileSync(join(s.dir, RHYTHM_FILE), "utf8")) as { days: Array<{ sent: number[] }> };
    expect(saved.days.flatMap((day) => day.sent).reduce((a, b) => a + b, 0)).toBe(3);
  });
  it("counts and gives proof for no fenced thread, no non-owner and no place without a briefing", () => {
    const s = setup({ isOwner, fenced });
    sent(s.host, desktop, "other");
    sent(s.host, script, "own");
    sent(s.host, service, "own");
    expect(s.host.ownerThread("own")).toBe(false);
    expect(s.host.rhythm.firsts()).toHaveLength(0);
    expect(existsSync(join(s.dir, OWNER_THREADS_FILE))).toBe(false);
    const off = setup({ isOwner, fenced, available: false });
    off.host.ownerMessage("bot", "own", AT);
    expect(off.host.ownerAdmits(desktop)).toBe(false);
    expect(off.host.ownerThread("own")).toBe(false);
  });
  it("answers ownerAdmits true only for the proven owner", () => {
    const s = setup({ isOwner, fenced });
    expect(s.host.ownerAdmits(desktop)).toBe(true);
    expect(s.host.ownerAdmits(device)).toBe(true);
    expect(s.host.ownerAdmits(script)).toBe(false);
    expect(s.host.ownerAdmits(service)).toBe(false);
  });
  it("does not throw and counts nothing when the thread fence throws", () => {
    const s = setup({ isOwner, fenced: () => { throw new Error("fence broke"); } });
    expect(() => s.host.ownerMessage("bot", "own", AT)).not.toThrow();
    expect(s.host.rhythm.firsts()).toHaveLength(0);
    expect(existsSync(join(s.dir, OWNER_THREADS_FILE))).toBe(false);
  });
  it("does not throw and counts nothing when the place check throws", () => {
    const s = setup({ isOwner, fenced, available: () => { throw new Error("place broke"); } });
    expect(() => s.host.ownerMessage("bot", "own", AT, 2)).not.toThrow();
    expect(s.host.rhythm.firsts()).toHaveLength(0);
    expect(existsSync(join(s.dir, OWNER_THREADS_FILE))).toBe(false);
  });
  it("removes only the owner count from the options of a turn that starts again", () => {
    expect(replayOptions({ threadId: "t", ownerRows: 2, sendId: "s" })).toEqual({ threadId: "t", ownerRows: undefined, sendId: "s" });
    expect(replayOptions<{ threadId: string; ownerRows?: number }>({ threadId: "t" }).ownerRows).toBeUndefined();
  });
  it("counts a message even when the proof cannot be saved, and keeps the thread unproven", () => {
    const s = setup({ isOwner, fenced, writeFile: (path, data, mode) => { if (path.endsWith(OWNER_THREADS_FILE)) throw new Error("disk full"); writeFileSync(path, data, mode); } });
    s.host.ownerMessage("bot", "own", AT);
    expect(s.host.rhythm.firsts()).toHaveLength(1);
    expect(s.host.ownerThread("own")).toBe(false);
  });

  describe("the saved file", () => {
    const write = (dir: string, threads: string[], mode = 0o600) => {
      const file = join(dir, OWNER_THREADS_FILE);
      writeFileSync(file, JSON.stringify({ version: 1, threads }));
      chmodSync(file, mode);
      return file;
    };
    const loaded = (dir: string, id = "a") => setup({ isOwner, fenced: () => true, dir }).host.ownerThread(id);
    const fresh = () => { const dir = mkdtempSync(join(tmpdir(), "seira-host-")); dirs.push(dir); return dir; };
    it("loads a private regular file", () => {
      const dir = fresh();
      write(dir, ["a"]);
      expect(loaded(dir)).toBe(true);
    });
    it("gives an empty set for 2001 ids, duplicates and an id over the length bound", () => {
      for (const threads of [Array.from({ length: 2001 }, (_, i) => `t${i}`), ["a", "a"], ["a", "x".repeat(201)]]) {
        const dir = fresh();
        write(dir, threads);
        expect(loaded(dir)).toBe(false);
      }
    });
    it("gives an empty set for a symlink", () => {
      const dir = fresh(), real = fresh();
      write(real, ["a"]);
      symlinkSync(join(real, OWNER_THREADS_FILE), join(dir, OWNER_THREADS_FILE));
      expect(loaded(dir)).toBe(false);
    });
    it("gives an empty set for a file over the size limit without parsing it", () => {
      const dir = fresh(), file = join(dir, OWNER_THREADS_FILE);
      writeFileSync(file, `{"version":1,"threads":["a"],"pad":"${"x".repeat(600 * 1024)}"}`);
      chmodSync(file, 0o600);
      expect(loaded(dir)).toBe(false);
      expect(readOwnedThreads(file)).toEqual([]);
    });
    it.skipIf(process.platform === "win32")("gives an empty set for a pipe and does not block", () => {
      const dir = fresh(), file = join(dir, OWNER_THREADS_FILE);
      execFileSync("mkfifo", [file]);
      expect(readOwnedThreads(file)).toEqual([]);
    });
    it("trusts only a regular file of the same user that others cannot reach", () => {
      const file = (over: object) => ({ isFile: () => true, mode: 0o100600, uid: 1000, size: 10, ...over });
      expect(trustedOwnerFile(file({}), 1000, false)).toBe(true);
      expect(trustedOwnerFile(file({ uid: 0 }), 1000, false)).toBe(false);
      expect(trustedOwnerFile(file({ mode: 0o100640 }), 1000, false)).toBe(false);
      expect(trustedOwnerFile(file({ isFile: () => false }), 1000, false)).toBe(false);
      expect(trustedOwnerFile(file({ size: 512 * 1024 + 1 }), 1000, false)).toBe(false);
      expect(trustedOwnerFile(file({ uid: 0, mode: 0o100666 }), 1000, true)).toBe(true);
    });
    it.skipIf(process.platform === "win32")("gives an empty set for a file others can read", () => {
      const dir = fresh();
      write(dir, ["a"], 0o640);
      expect(loaded(dir)).toBe(false);
    });
    it("keeps the prior set and order when a save fails, and reports no proof for the new id", () => {
      const dir = fresh();
      const failing = { on: false };
      const s = setup({ isOwner, fenced: () => true, dir, writeFile: (path, data, mode) => { if (failing.on) throw new Error("disk full"); writeFileSync(path, data, mode); } });
      sent(s.host, desktop, "a");
      sent(s.host, desktop, "b");
      failing.on = true;
      sent(s.host, desktop, "c");
      expect(s.host.ownerThread("c")).toBe(false);
      expect(s.host.ownerThread("a") && s.host.ownerThread("b")).toBe(true);
      failing.on = false;
      expect(JSON.parse(readFileSync(join(dir, OWNER_THREADS_FILE), "utf8")).threads).toEqual(["a", "b"]);
    });
    it("evicts by last use", () => {
      const dir = fresh();
      const s = setup({ isOwner, fenced: () => true, dir });
      sent(s.host, desktop, "old");
      sent(s.host, desktop, "mid");
      sent(s.host, desktop, "old");
      for (let i = 0; i < 1999; i += 1) sent(s.host, desktop, `t${i}`);
      expect(s.host.ownerThread("old")).toBe(true);
      expect(s.host.ownerThread("mid")).toBe(false);
    });
  });

  describe("through a deck accept", () => {
    const email = { messageId: "m1", threadId: "th-m1", from: "Ada <ada@x.test>", subject: "Hello", needsReply: true };
    function deckHost(fence: (threadId: string) => boolean) {
      const dir = mkdtempSync(join(tmpdir(), "seira-host-"));
      dirs.push(dir);
      const now = Date.parse("2026-12-03T06:30:00Z");
      const turns: string[] = [];
      const brief = {
        timeZone: () => "UTC", nextWakeAt: () => null,
        deckSource: () => ({ facts: { now, intro: false, needs: [], meetings: null, emails: [email], routines: [] }, botId: "chief", home: { botId: "chief", threadId: "chief-main" }, day: "2026-12-03", zone: "UTC" }),
        dismissEmail: () => {}, restoreEmail: () => {}, draftRecords: () => "[Records]\nWrite a reply as a draft.",
      };
      const host = createBriefingHost({
        dataDir: dir, now: () => now, available: () => true, isOwner, ownerThread: fence, brief: () => brief as never,
        routines: () => null, botName: () => "Ada", mainThread: () => "ada-main", threadBusy: () => false, startTurn: async (_bot, threadId) => { turns.push(threadId); },
      });
      return { host, turns, dir };
    }
    it("starts the turn in a conversation that passes the fences and records no proof", async () => {
      const s = deckHost(() => true);
      const reply = await s.host.deck.apply(s.host.deck.view().cards[0]!.id, "accept");
      expect(reply.status).toBe(200);
      expect(s.turns).toEqual(["chief-main"]);
      expect(s.host.ownerThread("chief-main")).toBe(false);
      expect(existsSync(join(s.dir, OWNER_THREADS_FILE))).toBe(false);
    });
    it("refuses a conversation where someone else wrote", async () => {
      const s = deckHost(ownerConversation({ botApi: () => false, outsideDriven: () => false, outsideStaysHere: () => false, confined: () => false, guestDriven: () => false, othersWrote: () => true, cloud: false, cloudOwnerOnly: () => false }));
      const reply = await s.host.deck.apply(s.host.deck.view().cards[0]!.id, "accept");
      expect(reply.status).toBe(409);
      expect(s.turns).toEqual([]);
      expect(s.host.ownerThread("chief-main")).toBe(false);
    });
  });
});

describe("conversations the bot API made", () => {
  const store = (task: { botApi?: boolean; botApiAsOwner?: boolean } | undefined) => ({
    botByThread: (id: string) => (id === "t" ? { id: "bot" } : null),
    taskByThread: (botId: string, id: string) => (botId === "bot" && id === "t" ? task : undefined),
  });
  it("is true for a task the API made, also when its key acts as the owner", () => {
    expect(apiMade(store({ botApi: true, botApiAsOwner: true }))("t")).toBe(true);
    expect(apiMade(store({ botApi: true }))("t")).toBe(true);
  });
  it("is false for a task the API did not make, and for an unknown thread", () => {
    expect(apiMade(store({}))("t")).toBe(false);
    expect(apiMade(store(undefined))("t")).toBe(false);
    expect(apiMade(store({ botApi: true }))("other")).toBe(false);
  });
});

describe("a conversation others wrote in", () => {
  const owners = new Set(["me"]);
  const user = (id: string, sender?: string) => ({ id, role: "user", text: "hi", ...(sender ? { sender: { id: sender } } : {}) }) as never;
  it("is theirs when a past message came from someone who is not an owner", () => {
    expect(othersInThread([user("1", "me"), user("2", "guest")], undefined, owners)).toBe(true);
  });
  it("is theirs when someone who is not an owner started it", () => {
    expect(othersInThread([], "guest", owners)).toBe(true);
  });
  it("is the owner's with owner keys, messages without a sender, and no starter", () => {
    expect(othersInThread([user("1", "me"), user("2")], undefined, owners)).toBe(false);
    expect(othersInThread([user("1")], "me", owners)).toBe(false);
  });
});

describe("forgetting through the host", () => {
  function habitHost(every?: (fn: () => void, ms: number) => void, extra: { writeFile?: (path: string, data: string, options: { mode: number }) => void; deck?: unknown; learn?: boolean } = {}) {
    const dir = mkdtempSync(join(tmpdir(), "seira-host-"));
    dirs.push(dir);
    if (extra.deck !== undefined) writeFileSync(join(dir, DECK_FILE), `${JSON.stringify(extra.deck)}\n`);
    let now = Date.parse("2026-12-03T06:30:00Z");
    const brief = {
      timeZone: () => "UTC", nextWakeAt: () => null,
      deckSource: () => ({ facts: { now, intro: false, needs: [], meetings: null, emails: [], routines: [] }, botId: "chief", home: { botId: "chief", threadId: "chief-main" }, day: "2026-12-03", zone: "UTC" }),
      dismissEmail: () => {}, restoreEmail: () => {}, draftRecords: () => [],
    };
    const host = createBriefingHost({
      dataDir: dir, now: () => now, ...(every ? { every } : {}), ...(extra.writeFile ? { writeFile: extra.writeFile } : {}), available: () => true, isOwner: () => true, ownerThread: () => true, brief: () => brief as never,
      routines: () => null, botName: () => "Ada", mainThread: () => "ada-main", threadBusy: () => false, startTurn: async () => undefined,
    });
    const days = lastWeekdays("2026-12-03");
    if (extra.learn !== false) ["09:10", "09:20", "09:30", "09:40", "09:50", "14:00", "16:00"].forEach((clock, index) => host.rhythm.sent("bot-a", Date.parse(`${days[index]}T${clock}:00Z`)));
    return { host, dir, set: (value: number) => { now = value; } };
  }

  it("clears the cached prompt line and the day's saved suggestion on forget, and reports the save", () => {
    const s = habitHost();
    for (let day = 0; day < 6; day += 1) for (let minute = 7 * 60; minute <= 12 * 60; minute += 15) { s.set(Date.parse("2026-11-27T00:00:00Z") + day * 86_400_000 + minute * 60_000); s.host.rhythm.ping("active"); }
    s.set(Date.parse("2026-12-03T10:00:00Z"));
    expect(s.host.promptLine()).toContain("usually");
    s.host.deck.view();
    expect(JSON.parse(readFileSync(join(s.dir, DECK_FILE), "utf8")).suggestion).toBeDefined();
    expect(s.host.forget()).toBe(true);
    expect(s.host.promptLine()).toBe("");
    expect(JSON.parse(readFileSync(join(s.dir, DECK_FILE), "utf8")).suggestion).toBeUndefined();
  });

  it("reports a failed save of the deck on forget", () => {
    const failing = { on: false };
    const s = habitHost(undefined, { writeFile: (path, data, mode) => { if (failing.on && path.endsWith(DECK_FILE)) throw new Error("disk full"); writeFileSync(path, data, mode); } });
    s.host.deck.view();
    expect(JSON.parse(readFileSync(join(s.dir, DECK_FILE), "utf8")).suggestion).toBeDefined();
    failing.on = true;
    expect(s.host.forget()).toBe(false);
    failing.on = false;
    s.host.start();
    expect(JSON.parse(readFileSync(join(s.dir, DECK_FILE), "utf8")).suggestion).toBeUndefined();
  });

  it("drops a saved suggestion at start when no first message is learned behind it", () => {
    const s = habitHost(undefined, { learn: false, deck: { version: 1, day: "2026-12-03", hidden: {}, suggestion: { day: "2026-12-03", botId: "bot-a", start: 540 } } });
    s.host.start();
    expect(JSON.parse(readFileSync(join(s.dir, DECK_FILE), "utf8")).suggestion).toBeUndefined();
  });

  it("keeps the 60 days once at start and every hour with an unref'd timer by default", () => {
    const ticks: Array<[() => void, number]> = [];
    const s = habitHost((fn, ms) => { ticks.push([fn, ms]); });
    s.host.rhythm.sent("bot-a", Date.parse("2026-08-01T09:00:00Z"));
    s.host.rhythm.flush();
    expect(JSON.parse(readFileSync(join(s.dir, RHYTHM_FILE), "utf8")).days.map((one: { day: string }) => one.day)).toContain("2026-08-01");
    s.host.start();
    expect(ticks.map(([, ms]) => ms)).toEqual([3_600_000]);
    expect(JSON.parse(readFileSync(join(s.dir, RHYTHM_FILE), "utf8")).days.map((one: { day: string }) => one.day)).not.toContain("2026-08-01");
    expect(() => habitHost().host.start()).not.toThrow();
  });
});

describe("learning switched off through the host", () => {
  it("gives no prompt line, the off answer and the default morning time", () => {
    const s = setup();
    s.learn(6);
    expect(s.host.promptLine()).toContain("usually");
    expect(s.host.morningClock()).toBe("06:45");
    expect(s.host.setLearning(false)).toBe(true);
    expect(s.host.promptLine()).toBe("");
    expect(s.host.toolText()).toBe(RHYTHM_OFF);
    expect(s.host.morningClock()).toBe("08:00");
    expect(s.host.rhythm.view()).toMatchObject({ paused: true });
    expect(s.host.setLearning(true)).toBe(true);
    expect(s.host.promptLine()).toContain("usually");
    expect(s.host.morningClock()).toBe("06:45");
  });

  it("clears the day's saved suggestion when turned off", () => {
    const dir = mkdtempSync(join(tmpdir(), "seira-host-"));
    dirs.push(dir);
    let now = Date.parse("2026-12-03T06:30:00Z");
    const brief = {
      timeZone: () => "UTC", nextWakeAt: () => null,
      deckSource: () => ({ facts: { now, intro: false, needs: [], meetings: null, emails: [], routines: [] }, botId: "chief", home: { botId: "chief", threadId: "chief-main" }, day: "2026-12-03", zone: "UTC" }),
      dismissEmail: () => {}, restoreEmail: () => {}, draftRecords: () => [],
    };
    const host = createBriefingHost({
      dataDir: dir, now: () => now, available: () => true, isOwner: () => true, ownerThread: () => true, brief: () => brief as never,
      routines: () => null, botName: () => "Ada", mainThread: () => "ada-main", threadBusy: () => false, startTurn: async () => undefined,
    });
    lastWeekdays("2026-12-03").forEach((day, index) => { if (index < 7) host.rhythm.sent("bot-a", Date.parse(`${day}T09:${10 + index}:00Z`)); });
    now += 1;
    host.deck.view();
    expect(JSON.parse(readFileSync(join(dir, DECK_FILE), "utf8")).suggestion).toBeDefined();
    expect(host.setLearning(false)).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, DECK_FILE), "utf8")).suggestion).toBeUndefined();
    expect(host.deck.view().cards.some((card) => card.id.startsWith("habit-"))).toBe(false);
    expect(host.deck.view().rhythmDaysLeft).toBe(0);
    host.ownerMessage("bot-a", "chat-off", now);
    expect(host.ownerThread("chat-off")).toBe(false);
    expect(existsSync(join(dir, OWNER_THREADS_FILE))).toBe(false);
  });

  it("reports a saved Off through the route when the deck write fails, and retries the deck", async () => {
    let failDeck = true;
    const seed = setup();
    const deckPath = join(seed.dir, DECK_FILE);
    writeFileSync(deckPath, JSON.stringify({ version: 1, day: "2026-11-27", hidden: {}, suggestion: { day: "2026-11-27", botId: "bot-a", start: 540 } }));
    const { host } = setup({ dir: seed.dir, writeFile: (path, data, options) => {
      if (path === deckPath && failDeck) throw new Error("deck unavailable");
      writeFileSync(path, data, options);
    } });
    const answers: Array<[number, unknown]> = [];
    await host.routes[1]!({
      req: {} as never, res: {} as never, url: new URL("http://x/api/rhythm"), path: "/api/rhythm", method: "PUT", auth: OWNER,
      json: ((_res: unknown, status: number, value: unknown) => { answers.push([status, value]); }) as never,
      readBody: (async () => ({ learning: false })) as never,
    });
    expect(answers).toEqual([[200, { ok: true }]]);
    expect(setup({ dir: seed.dir }).host.rhythm.learning()).toBe(false);
    expect(JSON.parse(readFileSync(deckPath, "utf8")).suggestion).toBeDefined();
    failDeck = false;
    host.start();
    expect(JSON.parse(readFileSync(deckPath, "utf8")).suggestion).toBeUndefined();
  });
});
