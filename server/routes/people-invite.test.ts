import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { BotVisibility } from "../../shared/wire.ts";
import { MAX_INVITE_ENTRIES } from "../../shared/people-plan.ts";
import { DepartmentAccess } from "../department-access.ts";
import { createDepartmentAccessHost } from "../host/department-access-host.ts";
import { createPeopleLimit } from "../people-limit.ts";
import { removeTempDir } from "../testing/cleanup.ts";
import { createPeopleInviteRoutes } from "./people-invite.ts";

const dirs: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) await removeTempDir(dir);
});

type Lists = { admins: string[]; members: string[] };

function fixture(options: { cloudHome?: boolean; elsewhere?: boolean; lists?: Lists } = {}) {
  vi.stubEnv("SEIRA_SIGNIN_EMAILS", "");
  vi.stubEnv("SEIRA_SIGNIN_MEMBER_EMAILS", "");
  const dataDir = mkdtempSync(join(tmpdir(), "seira-invite-"));
  dirs.push(dataDir);
  // A data folder an earlier version used: everyone listed holds a place, so the free limit counts them.
  writeFileSync(join(dataDir, "messages.db"), "");
  const state = { lists: options.lists ?? { admins: ["boss@corp.test"], members: ["m1@corp.test"] }, failSave: false, saves: 0, saved: 0 };
  // Like the production setter: the bot changes in memory first, then the save runs, and `failOn` says which calls (1, 2, ...) have a save that throws.
  const store = { calls: 0, failOn: (_call: number) => false, saved: new Map<string, unknown>() };
  const access = new DepartmentAccess(join(dataDir, "department-access.json"));
  const bots: Array<{ id: string; name: string; section?: string; visibility?: unknown }> = [
    { id: "a", name: "Ana", section: "Sales", visibility: { people: ["x@corp.test"] } },
    { id: "b", name: "Bea", section: "Finance", visibility: "everyone" },
  ];
  const audiences: Array<{ id: string; visibility: BotVisibility }> = [];
  const host = createDepartmentAccessHost({
    access, sections: () => ["Sales", "Finance"], keyOf: (name) => `key:${name}`, ensureKey: (name) => `key:${name}`,
    elsewhere: () => options.elsewhere === true, visible: () => { throw new Error("not used"); }, forgetVisibility() {}, closeStreams() {},
    bots: () => bots, record() {},
    setAudience: (id, visibility) => {
      audiences.push({ id, visibility });
      const bot = bots.find((one) => one.id === id);
      if (bot) bot.visibility = visibility;
      store.calls += 1;
      if (store.failOn(store.calls)) throw new Error("disk full");
      store.saved.set(id, visibility);
    },
    announceAudiences() {},
  });
  const people = createPeopleLimit({ dataDir, env: {}, lists: () => state.lists, sessions: () => [], revoke() {}, applies: true, enterpriseUnlimited: () => false });
  const route = createPeopleInviteRoutes({
    people, grants: host, dataDir, cloudHome: options.cloudHome === true,
    lists: () => ({ admins: [...state.lists.admins], members: [...state.lists.members] }),
    save: (lists) => { state.saves += 1; if (state.failSave) throw new Error("disk full"); state.lists = { admins: [...lists.admins], members: [...lists.members] }; },
    saved: () => { state.saved += 1; },
  });
  const call = async (body: unknown, scopes: string[] = ["admin", "client"], method = "POST") => {
    let out: { status: number; body: Record<string, unknown> } | null = null;
    const answered = await route({
      req: {} as never, res: {} as never, url: new URL("http://host/api/people/invite"), path: "/api/people/invite", method,
      auth: { kind: "session", scopes } as never,
      json: ((_res: unknown, status: number, reply: Record<string, unknown>) => { out = { status, body: reply }; }) as never,
      readBody: (async () => body) as never,
    });
    return { answered, ...(out ?? { status: 0, body: {} as Record<string, unknown> }) };
  };
  for (const bot of bots) store.saved.set(bot.id, bot.visibility);
  // The live state, and the state a restart would load: lists, grants (read from the file again) and audiences.
  const everything = () => ({
    lists: state.lists, grants: access.all(), audiences: bots.map((bot) => bot.visibility),
    onDisk: { grants: new DepartmentAccess(join(dataDir, "department-access.json")).all(), audiences: bots.map((bot) => store.saved.get(bot.id)) },
  });
  return { state, store, access, bots, audiences, call, everything, dataDir };
}

const INVITE = { entries: ["ada@corp.test", "bob@corp.test"], role: "member" } as const;

describe("people invite route", () => {
  it("adds the people and their grants together", async () => {
    const { call, state, access } = fixture();
    const reply = await call({ ...INVITE, access: { departments: [{ name: "Sales", level: "view" }], bots: [] } });
    expect(reply).toMatchObject({ status: 200, body: { ok: true, entries: ["ada@corp.test", "bob@corp.test"] } });
    expect(state.lists).toEqual({ admins: ["boss@corp.test"], members: ["m1@corp.test", "ada@corp.test", "bob@corp.test"] });
    expect(Object.keys(access.all()).sort()).toEqual(["ada@corp.test", "bob@corp.test"]);
    expect(state.saves).toBe(1);
    expect(state.saved).toBe(1);
  });

  it("gives the admin role to each address and clears an older grant of a new address in the same unit", async () => {
    const { call, state, access } = fixture();
    access.set("ada@corp.test", { departments: [{ id: "key:Sales", level: "chat" }], bots: [] });
    const reply = await call({ entries: ["ada@corp.test"], role: "admin", access: null });
    expect(reply.status).toBe(200);
    expect(state.lists.admins).toEqual(["boss@corp.test", "ada@corp.test"]);
    expect(access.all()).toEqual({});
  });

  it("adds each new address to the bots it joins, with the admin's confirmation", async () => {
    const { call, bots, access } = fixture();
    const grant = { departments: [], bots: [{ id: "a", level: "chat" }] };
    expect((await call({ ...INVITE, access: grant })).status).toBe(400);
    expect(bots[0]!.visibility).toEqual({ people: ["x@corp.test"] });
    expect((await call({ ...INVITE, access: grant, admitBots: true })).status).toBe(200);
    expect(bots[0]!.visibility).toEqual({ people: ["x@corp.test", "ada@corp.test", "bob@corp.test"] });
    expect(access.all()["bob@corp.test"]?.admitted).toEqual(["a"]);
  });

  describe("partial failure", () => {
    it("saves no grant and no sign-in entry when the lists cannot be saved, and puts the bot audiences back", async () => {
      const { call, state, everything } = fixture();
      const before = everything();
      state.failSave = true;
      const reply = await call({ ...INVITE, access: { departments: [{ name: "Finance", level: "chat" }], bots: [{ id: "a", level: "chat" }] }, admitBots: true });
      expect(reply.status).toBe(500);
      expect(reply.body.error).toBe("Nothing was saved. Try again.");
      expect(everything()).toEqual(before);
      expect(state.saved).toBe(0);
    });

    it("puts back a bot whose setter changed it and then threw, live and saved", async () => {
      const { call, state, store, everything } = fixture();
      const before = everything();
      store.failOn = () => true;
      const reply = await call({ ...INVITE, access: { departments: [], bots: [{ id: "a", level: "chat" }] }, admitBots: true });
      expect(reply.status).toBe(500);
      expect(everything().audiences).toEqual(before.audiences);
      // The restore fails the same way here, so the reply must not claim that nothing was saved.
      expect(reply.body.error).not.toBe("Nothing was saved. Try again.");
      expect(String(reply.body.error)).toContain("may still be saved");
      expect(state.lists).toEqual(before.lists);
      expect(state.saves).toBe(0);
      expect(state.saved).toBe(0);
    });

    it("leaves no trace when only the first setter call fails", async () => {
      const { call, state, store, everything } = fixture();
      const before = everything();
      store.failOn = (call) => call === 1;
      const reply = await call({ ...INVITE, access: { departments: [], bots: [{ id: "a", level: "chat" }] }, admitBots: true });
      expect(reply).toMatchObject({ status: 500, body: { error: "Nothing was saved. Try again." } });
      expect(everything()).toEqual(before);
      expect(state.saves).toBe(0);
      expect(state.saved).toBe(0);
    });

    describe("with a domain that is already listed", () => {
      const listed = { admins: ["boss@corp.test"], members: ["@corp.test"] };
      const access = { departments: [], bots: [{ id: "a", level: "chat" }] };

      it("adds an address inside the domain and keeps the domain entry", async () => {
        const { call, state } = fixture({ lists: listed });
        const reply = await call({ entries: ["ada@corp.test"], role: "member", access: { departments: [{ name: "Sales", level: "chat" }], bots: [] } });
        expect(reply.status).toBe(200);
        expect(state.lists.members).toEqual(["@corp.test", "ada@corp.test"]);
      });

      it("changes nothing, live or saved, when the commit fails", async () => {
        const { call, state, everything } = fixture({ lists: listed });
        const before = everything();
        state.failSave = true;
        const reply = await call({ entries: ["ada@corp.test"], role: "member", access, admitBots: true });
        expect(reply).toMatchObject({ status: 500, body: { error: "Nothing was saved. Try again." } });
        expect(everything()).toEqual(before);
        expect(state.lists).toEqual(listed);
      });

      it("changes nothing, live or saved, when the setter fails after it changed the bot", async () => {
        const { call, state, store, audiences, everything } = fixture({ lists: listed });
        const before = everything();
        store.failOn = () => true;
        // The person can already sign in through the domain: a leftover audience would show the bot to them.
        const reply = await call({ entries: ["ada@corp.test"], role: "member", access, admitBots: true });
        expect(reply.status).toBe(500);
        expect(audiences[0]).toEqual({ id: "a", visibility: { people: ["x@corp.test", "ada@corp.test"] } });
        expect(everything().audiences).toEqual(before.audiences);
        expect(everything().lists).toEqual(before.lists);
        expect(state.saved).toBe(0);
      });
    });

    it("saves no sign-in entry when a grant write fails", async () => {
      const { call, state, access, everything } = fixture();
      const before = everything();
      vi.spyOn(access, "setMany").mockImplementation(() => { throw new Error("disk full"); });
      const reply = await call({ ...INVITE, access: { departments: [{ name: "Sales", level: "view" }], bots: [] } });
      expect(reply.status).toBe(409);
      expect(everything()).toEqual(before);
      expect(state.saves).toBe(0);
    });

    it("changes nothing when a later address is refused", async () => {
      const { call, state, everything } = fixture();
      const before = everything();
      // A domain cannot join a bot that is shared with some people only; the address before it must not stay saved.
      const reply = await call({ entries: ["ada@corp.test", "@corp.test"], role: "member", access: { departments: [], bots: [{ id: "a", level: "chat" }] }, admitBots: true });
      expect(reply.status).toBe(400);
      expect(everything()).toEqual(before);
      expect(state.saves).toBe(0);
    });

    it("changes nothing when the grant names a department or bot that does not exist", async () => {
      const { call, everything } = fixture();
      const before = everything();
      expect((await call({ ...INVITE, access: { departments: [{ name: "Nowhere", level: "chat" }], bots: [] } })).status).toBe(400);
      expect((await call({ ...INVITE, access: { departments: [], bots: [{ id: "zz", level: "chat" }] } })).status).toBe(400);
      expect((await call({ ...INVITE, access: { departments: [], bots: [] } })).status).toBe(400);
      expect(everything()).toEqual(before);
    });
  });

  describe("a concurrent edit", () => {
    it("is kept: the new people are added to the lists as they are now, not as the dialog loaded them", async () => {
      const { call, state, access } = fixture();
      access.set("zed@corp.test", { departments: [{ id: "key:Finance", level: "view" }], bots: [] });
      // Another admin adds a member and removes one while this admin's dialog is open.
      state.lists = { admins: ["boss@corp.test", "boss2@corp.test"], members: ["cy@corp.test"] };
      const reply = await call({ ...INVITE, access: { departments: [{ name: "Sales", level: "chat" }], bots: [] } });
      expect(reply.status).toBe(200);
      expect(state.lists).toEqual({ admins: ["boss@corp.test", "boss2@corp.test"], members: ["cy@corp.test", "ada@corp.test", "bob@corp.test"] });
      expect(Object.keys(access.all()).sort()).toEqual(["ada@corp.test", "bob@corp.test", "zed@corp.test"]);
    });

    it("is refused with 409 when it already added one of the addresses, and nothing changes", async () => {
      const { call, state, everything } = fixture();
      state.lists = { admins: ["boss@corp.test"], members: ["m1@corp.test", "Bob@Corp.test"] };
      const before = everything();
      const reply = await call({ ...INVITE, role: "admin", access: { departments: [{ name: "Sales", level: "chat" }], bots: [] } });
      expect(reply).toMatchObject({ status: 409, body: { code: "lists_changed" } });
      expect(everything()).toEqual(before);
      expect(state.saves).toBe(0);
    });
  });

  it("keeps the free limit on the server", async () => {
    const { call, state, everything } = fixture();
    // Boss and m1 hold two places of five.
    expect((await call({ entries: ["a1@corp.test", "a2@corp.test", "a3@corp.test", "a4@corp.test"], role: "member", access: { departments: [{ name: "Sales", level: "chat" }], bots: [] } })).status).toBe(409);
    expect(state.lists.members).toEqual(["m1@corp.test"]);
    expect(everything().grants).toEqual({});
    const full = await call({ entries: ["a1@corp.test", "a2@corp.test", "a3@corp.test", "a4@corp.test"], role: "member" });
    expect(full).toMatchObject({ status: 409, body: { code: "people_full" } });
    expect((await call({ entries: ["a1@corp.test", "a2@corp.test", "a3@corp.test"], role: "member" })).status).toBe(200);
    expect(state.lists.members).toHaveLength(4);
  });

  it("refuses a person who is not an admin", async () => {
    const { call, everything } = fixture();
    const before = everything();
    const reply = await call({ ...INVITE }, ["client"]);
    expect(reply).toMatchObject({ status: 403 });
    expect(everything()).toEqual(before);
  });

  it("answers only POST /api/people/invite", async () => {
    const { call } = fixture();
    expect((await call(INVITE, ["admin"], "GET")).answered).toBeTypeOf("symbol");
  });

  describe("bad input", () => {
    const bad: Array<[string, unknown]> = [
      ["no body", undefined],
      ["a list as the body", ["ada@corp.test"]],
      ["no entries", { role: "member" }],
      ["an empty list", { entries: [], role: "member" }],
      ["entries that are not a list", { entries: "ada@corp.test", role: "member" }],
      ["a wrong role", { entries: ["ada@corp.test"], role: "owner" }],
      ["no role", { entries: ["ada@corp.test"] }],
      ["an entry that is not text", { entries: [42], role: "member" }],
      ["a text with two addresses", { entries: ["ada@corp.test,bob@corp.test"], role: "member" }],
      ["an address with a space", { entries: ["ada @corp.test"], role: "member" }],
      ["an address with no domain", { entries: ["ada"], role: "member" }],
      ["a bare @", { entries: ["@"], role: "member" }],
      ["an entry that is too long", { entries: [`${"a".repeat(400)}@corp.test`], role: "member" }],
      ["a grant that is not an object", { entries: ["ada@corp.test"], role: "member", access: "all" }],
      ["a grant level that does not exist", { entries: ["ada@corp.test"], role: "member", access: { departments: [{ name: "Sales", level: "root" }], bots: [] } }],
    ];
    it.each(bad)("refuses %s and changes nothing", async (_name, body) => {
      const { call, everything } = fixture();
      const before = everything();
      const reply = await call(body);
      expect(reply.status).toBe(400);
      expect(everything()).toEqual(before);
    });

    it(`refuses more than ${MAX_INVITE_ENTRIES} entries`, async () => {
      const { call, everything } = fixture();
      const before = everything();
      const entries = Array.from({ length: MAX_INVITE_ENTRIES + 1 }, (_, index) => `p${index}@corp.test`);
      expect(await call({ entries, role: "member" })).toMatchObject({ status: 400, body: { code: "invite_too_many" } });
      expect(everything()).toEqual(before);
    });

    it("reads the most it allows as a request, still holds it to the free limit, and counts a repeated address once", async () => {
      const { call, state } = fixture({ lists: { admins: ["boss@corp.test"], members: [] } });
      const entries = Array.from({ length: MAX_INVITE_ENTRIES }, (_, index) => `p${index}@corp.test`);
      expect(await call({ entries, role: "member" })).toMatchObject({ status: 409, body: { code: "people_full" } });
      const repeated = await call({ entries: ["ADA@corp.test", "ada@corp.test", " ada@corp.test "], role: "member" });
      expect(repeated.status).toBe(200);
      expect(state.lists.members).toEqual(["ada@corp.test"]);
    });

    it("refuses a list that would pass the size of the config file's lists", async () => {
      const admins = Array.from({ length: 500 }, (_, index) => `a${index}@corp.test`);
      const { call, everything } = fixture({ lists: { admins, members: [] } });
      const before = everything();
      expect(await call({ entries: ["ada@corp.test"], role: "admin" })).toMatchObject({ status: 400, body: { code: "invite_too_many" } });
      expect(everything()).toEqual(before);
    });
  });

  it("refuses when the environment decides who may sign in, and changes nothing", async () => {
    const { call, everything } = fixture();
    vi.stubEnv("SEIRA_SIGNIN_EMAILS", "root@corp.test");
    const before = everything();
    expect(await call({ entries: ["ada@corp.test"], role: "admin" })).toMatchObject({ status: 409, body: { code: "signin_env" } });
    expect(everything()).toEqual(before);
  });

  it("saves no list on a Cloud home", async () => {
    const { call, everything } = fixture({ cloudHome: true });
    const before = everything();
    expect(await call(INVITE)).toMatchObject({ status: 403, body: { code: "cloud_personal" } });
    expect(everything()).toEqual(before);
  });

  it("adds people to the lists on a server whose grants live elsewhere, and refuses a grant there", async () => {
    const { call, state } = fixture({ elsewhere: true });
    expect((await call({ ...INVITE, access: { departments: [{ name: "Sales", level: "chat" }], bots: [] } })).status).toBe(409);
    expect(state.saves).toBe(0);
    expect((await call({ ...INVITE, access: null })).status).toBe(200);
    expect(state.lists.members).toEqual(["m1@corp.test", "ada@corp.test", "bob@corp.test"]);
  });
});
