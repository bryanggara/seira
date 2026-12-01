import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DATA_DIR } from "../config.ts";
import "../server-line-packs.ts";
import { DepartmentAccess } from "../department-access.ts";
import { Store, type StoreChange } from "../store.ts";
import { createBotAudience } from "./bot-audience.ts";
import { createDepartmentAccessHost } from "./department-access-host.ts";

const selection = () => ({ instanceId: "claude", model: "claude-sonnet-5" });
const MAY_REMAIN = "The invite failed and some of it may still be saved. Check the audience of each bot and the access of each person you invited, then try again.";

/** The production path of an audience change: a real Store with a listener like the one that sends bot frames to members, the real
 * `createBotAudience`, and the real access host. Only the sockets are fakes: each one writes to `frames`. */
function fixture() {
  rmSync(DATA_DIR, { recursive: true, force: true });
  const store = new Store(selection);
  const ana = store.createBot({ name: "Ana", visibility: { people: ["x@corp.test"] } });
  const bea = store.createBot({ name: "Bea", visibility: { people: ["x@corp.test"] } });
  const room = store.createGroup("Sales room", [ana.id, bea.id]);
  const frames: string[] = [];
  const watchedAt: Array<{ frame: string; visibility: unknown }> = [];
  // What the server's store listener does for members: one bot frame per "bot" change.
  store.onChange((change: StoreChange) => {
    if (change.type !== "bot") return;
    frames.push(`bot:${change.botId}`);
    watchedAt.push({ frame: `bot:${change.botId}`, visibility: store.bot(change.botId)?.visibility });
  });
  let audienceChanges = 0;
  // Like the server's visibility cache: one read is kept until `forgetVisibility` runs.
  let cache: unknown[] | null = null;
  let forgets = 0;
  const botAudience = createBotAudience({
    store: () => store,
    group: (group) => frames.push(`group:${group.id}`),
    sections: () => frames.push("sections"),
    audienceChanged: () => { audienceChanges += 1; },
  });
  const access = new DepartmentAccess(join(DATA_DIR, "department-access.json"));
  const closed: number[] = [];
  const host = createDepartmentAccessHost({
    access, sections: () => [], keyOf: (name) => name, ensureKey: (name) => name, elsewhere: () => false,
    visible: () => { throw new Error("not used"); }, forgetVisibility: () => { cache = null; forgets += 1; },
    // The server closes the streams of members here, and counts that as an audience change too.
    closeStreams: () => { audienceChanges += 1; closed.push(audienceChanges); },
    bots: () => store.bots, record() {},
    setAudience: (id, visibility) => botAudience.set(id, visibility),
    announceAudiences: (ids) => botAudience.announce(ids),
  });
  const grant = { departments: [], bots: [{ id: ana.id, level: "chat" }, { id: bea.id, level: "chat" }] };
  const invite = (commit: () => void) => host.changeMany({ entries: ["ada@corp.test"], access: grant, admitBots: true }, commit);
  const audiences = () => [ana.id, bea.id].map((id) => store.bot(id)?.visibility);
  const edit = () => host.change({ entry: "ada@corp.test", access: grant, admitBots: true });
  const cached = () => (cache ??= audiences());
  return { edit, cached, forgets: () => forgets, store, ana, bea, room, frames, watchedAt, audienceChanges: () => audienceChanges, closed, botAudience, access, invite, audiences };
}

const WIDER = { people: ["x@corp.test", "ada@corp.test"] };
const SAME = { people: ["x@corp.test"] };

beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => undefined); });
afterEach(() => { vi.restoreAllMocks(); rmSync(DATA_DIR, { recursive: true, force: true }); });

describe("an audience change reaches members only after the invite is saved", () => {
  it("changes and saves a bot without a frame, a broadcast, or a closed stream", () => {
    const { botAudience, ana, store, frames, audienceChanges } = fixture();
    botAudience.set(ana.id, WIDER);
    expect(store.bot(ana.id)?.visibility).toEqual(WIDER);
    expect(frames).toEqual([]);
    expect(audienceChanges()).toBe(0);
  });

  it("announces each bot, room and the department list one time, with the final state, after the commit", () => {
    const f = fixture();
    const order: string[] = [];
    expect(f.invite(() => { order.push(`commit with ${f.frames.length} frames sent`); })).toEqual({ ok: true });
    expect(order).toEqual(["commit with 0 frames sent"]);
    expect(f.frames.sort()).toEqual([`bot:${f.ana.id}`, `bot:${f.bea.id}`, `group:${f.room.id}`, "sections"].sort());
    expect(f.watchedAt.map((one) => one.visibility)).toEqual([WIDER, WIDER]);
    expect(f.audiences()).toEqual([WIDER, WIDER]);
    expect(f.audienceChanges()).toBeGreaterThan(0);
    expect(f.access.all()["ada@corp.test"]).toBeDefined();
  });

  it("sends nothing when the commit fails, and the bots are back", () => {
    const f = fixture();
    expect(f.invite(() => { throw new Error("disk full"); })).toEqual({ ok: false, status: 500, error: "Nothing was saved. Try again." });
    expect(f.frames).toEqual([]);
    expect(f.audienceChanges()).toBe(0);
    expect(f.closed).toEqual([]);
    expect(f.audiences()).toEqual([SAME, SAME]);
    expect(f.access.all()).toEqual({});
  });

  it("sends nothing when a later bot fails to save, and the first bot is back", () => {
    const f = fixture();
    let calls = 0;
    // The real setter assigns first and then saves: the second save throws.
    vi.spyOn(f.store as unknown as { saveBots(): void }, "saveBots").mockImplementation(() => { calls += 1; if (calls === 2) throw new Error("disk full"); });
    const commit = vi.fn();
    expect(f.invite(commit)).toEqual({ ok: false, status: 500, error: "Nothing was saved. Try again." });
    expect(commit).not.toHaveBeenCalled();
    expect(f.frames).toEqual([]);
    expect(f.audienceChanges()).toBe(0);
    expect(f.audiences()).toEqual([SAME, SAME]);
  });

  it("sends nothing and says so when a bot cannot be put back", () => {
    const f = fixture();
    let calls = 0;
    vi.spyOn(f.store as unknown as { saveBots(): void }, "saveBots").mockImplementation(() => { calls += 1; if (calls >= 2) throw new Error("disk full"); });
    const commit = vi.fn();
    expect(f.invite(commit)).toEqual({ ok: false, status: 500, error: MAY_REMAIN });
    expect(commit).not.toHaveBeenCalled();
    expect(f.frames).toEqual([]);
    // No frame; the streams of the person it names close so they read their access again.
    expect(f.closed).toHaveLength(1);
    // The new grant stays: a grant only limits what the person sees.
    expect(f.access.all()["ada@corp.test"]).toBeDefined();
  });

  it("keeps the saved invite when the announcement fails afterwards", () => {
    const f = fixture();
    vi.spyOn(f.store, "announceBot").mockImplementation(() => { throw new Error("socket closed"); });
    const commit = vi.fn();
    expect(f.invite(commit)).toEqual({ ok: true });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(f.access.all()["ada@corp.test"]).toBeDefined();
    expect(f.audiences()).toEqual([WIDER, WIDER]);
  });

  describe("a change of one entry", () => {
    it("announces one time after the save and clears the visibility cache", () => {
      const f = fixture();
      expect(f.cached()).toEqual([SAME, SAME]);
      expect(f.edit()).toEqual({ ok: true });
      expect(f.frames.sort()).toEqual([`bot:${f.ana.id}`, `bot:${f.bea.id}`, `group:${f.room.id}`, "sections"].sort());
      expect(f.watchedAt.map((one) => one.visibility)).toEqual([WIDER, WIDER]);
      expect(f.cached()).toEqual([WIDER, WIDER]);
      expect(f.access.all()["ada@corp.test"]).toBeDefined();
    });

    it("puts back the grant and the bots when the second bot changes and fails to save, with no frame", () => {
      const f = fixture();
      expect(f.cached()).toEqual([SAME, SAME]);
      let calls = 0;
      vi.spyOn(f.store as unknown as { saveBots(): void }, "saveBots").mockImplementation(() => { calls += 1; if (calls === 2) throw new Error("disk full"); });
      expect(f.edit()).toEqual({ ok: false, status: 500, error: "Nothing was saved. Try again." });
      expect(f.frames).toEqual([]);
      expect(f.audienceChanges()).toBe(0);
      expect(f.closed).toEqual([]);
      expect(f.audiences()).toEqual([SAME, SAME]);
      expect(f.access.all()).toEqual({});
      expect(f.forgets()).toBeGreaterThan(0);
      expect(f.cached()).toEqual([SAME, SAME]);
    });

    it("fails closed when a bot cannot be put back: not ok, grant kept, no frame, the person's streams closed, cache cleared", () => {
      const f = fixture();
      expect(f.cached()).toEqual([SAME, SAME]);
      let calls = 0;
      vi.spyOn(f.store as unknown as { saveBots(): void }, "saveBots").mockImplementation(() => { calls += 1; if (calls >= 2) throw new Error("disk full"); });
      expect(f.edit()).toEqual({ ok: false, status: 500, error: MAY_REMAIN });
      expect(f.frames).toEqual([]);
      expect(f.closed).toHaveLength(1);
      expect(f.access.all()["ada@corp.test"]).toBeDefined();
      expect(f.forgets()).toBeGreaterThan(0);
      expect(f.cached()).toEqual(f.audiences());
    });
  });
});
