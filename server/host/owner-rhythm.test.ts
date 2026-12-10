import { mkdtempSync, readFileSync, readdirSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createOwnerRhythm, RHYTHM_FILE } from "./owner-rhythm.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function setup(options: { zone?: string; start?: string; enabled?: boolean; dir?: string; failing?: { on: boolean } } = {}) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), "seira-rhythm-"));
  if (!options.dir) dirs.push(dir);
  let now = Date.parse(options.start ?? "2026-12-03T09:20:00Z");
  const rhythm = createOwnerRhythm({ dataDir: dir, now: () => now, timeZone: () => options.zone ?? "UTC", enabled: () => options.enabled ?? true, ...(options.failing ? { writeFile: (path, data, mode) => { if (options.failing!.on) throw new Error("disk full"); writeFileSync(path, data, mode); } } : {}) });
  const file = () => JSON.parse(readFileSync(join(dir, RHYTHM_FILE), "utf8")) as { days: Array<{ day: string; active: string; typing: string; meeting: string; sent: number[] }>; firsts: unknown[]; quick: unknown[]; declined: string[] };
  /** The person is around from `from` to `to` (clock "HH:MM" on `day`), a ping every 30 minutes. */
  const visit = (day: string, from: string, to: string) => {
    for (let at = Date.parse(`${day}T${from}:00Z`); at <= Date.parse(`${day}T${to}:00Z`); at += 30 * MINUTE) {
      now = at;
      rhythm.ping();
    }
  };
  return { rhythm, dir, file, visit, now: () => now, set: (iso: string) => { now = Date.parse(iso); }, advance: (ms: number) => { now += ms; } };
}

function writeOld(dir: string, days: string[]): void {
  const day = (one: string) => ({ day: one, zone: "UTC", active: "0".repeat(23) + "1", typing: "0".repeat(24), meeting: "0".repeat(24), sent: Array.from({ length: 24 }, () => 0) });
  writeFileSync(join(dir, RHYTHM_FILE), `${JSON.stringify({ version: 1, days: days.map(day), firsts: [], quick: [], declined: [] })}\n`);
}

describe("the owner's rhythm: recording", () => {
  it("marks the current 15-minute slot, counted from 4:00, for a ping with no state and for state active", () => {
    const s = setup();
    s.rhythm.ping();
    s.advance(HOUR);
    s.rhythm.ping("active");
    const today = s.rhythm.view()!.today;
    expect(today).toHaveLength(96);
    // 09:20 is 320 minutes after 4:00, slot 21; 10:20 is slot 25.
    expect([...today].flatMap((char, slot) => (char === "a" ? [slot] : []))).toEqual([21, 25]);
  });

  it("marks a slot active and typing for state typing", () => {
    const s = setup();
    s.rhythm.ping("typing");
    expect(s.rhythm.view()!.today[21]).toBe("t");
    expect(s.rhythm.view()!.today.replaceAll("-", "")).toBe("t");
    s.rhythm.flush();
    expect(s.file().days[0]!.active).not.toBe("0".repeat(24));
  });

  it("marks nothing for state away", () => {
    const s = setup();
    s.rhythm.ping("away");
    expect(s.rhythm.view()!.today).toBe("-".repeat(96));
    expect(existsSync(join(s.dir, RHYTHM_FILE))).toBe(false);
  });

  it("starts the day at 4:00 in the person's zone", () => {
    // 20:30 UTC on 2 December is 03:30 on 3 December in Jakarta: still the 2 December rhythm day, its last slot.
    const s = setup({ zone: "Asia/Jakarta", start: "2026-12-02T20:30:00Z" });
    s.rhythm.ping();
    s.advance(30 * MINUTE);
    s.rhythm.ping();
    s.rhythm.flush();
    expect(s.file().days.map((day) => day.day)).toEqual(["2026-12-02", "2026-12-03"]);
    expect(s.rhythm.view()!.today[0]).toBe("a");
  });

  it("adds 1 to the local hour's sent count for each message, and keeps the first minute per bot per day", () => {
    const s = setup();
    s.rhythm.sent("bot-a", s.now());
    s.rhythm.sent("bot-a", s.now() + 5 * MINUTE);
    s.rhythm.sent("bot-b", s.now() + 6 * MINUTE);
    s.rhythm.flush();
    const saved = s.file();
    expect(saved.days[0]!.sent[9]).toBe(3);
    expect(saved.days[0]!.sent.reduce((sum, n) => sum + n, 0)).toBe(3);
    expect(saved.firsts).toEqual([{ day: "2026-12-03", botId: "bot-a", minute: 320 }, { day: "2026-12-03", botId: "bot-b", minute: 326 }]);
  });

  it("marks the slots a meeting covers, today only", () => {
    const s = setup({ start: "2026-12-03T09:00:00Z" });
    s.rhythm.meetings([
      { start: Date.parse("2026-12-03T10:00:00Z"), end: Date.parse("2026-12-03T11:10:00Z") },
      { start: Date.parse("2026-12-04T10:00:00Z"), end: Date.parse("2026-12-04T11:00:00Z") },
    ]);
    const today = s.rhythm.view()!.today;
    // 10:00 is slot 24; 11:10 ends inside slot 28.
    expect([...today].flatMap((char, slot) => (char === "m" ? [slot] : []))).toEqual([24, 25, 26, 27, 28]);
  });

  it("writes at most once a minute, and keeps no more than 60 days and no text", () => {
    const s = setup({ start: "2026-12-03T09:14:50Z" });
    const marks = () => BigInt(`0x${s.file().days[0]!.active}`).toString(2).split("1").length - 1;
    s.rhythm.ping();
    s.advance(20_000);
    s.rhythm.ping();
    expect(marks()).toBe(1);
    s.advance(MINUTE);
    s.rhythm.ping();
    expect(marks()).toBe(2);
    for (let day = 0; day < 70; day += 1) {
      s.advance(24 * HOUR);
      s.rhythm.ping();
    }
    s.rhythm.sent("bot-a", s.now());
    s.rhythm.flush();
    const saved = s.file();
    expect(saved.days).toHaveLength(60);
    expect(Object.keys(saved).sort()).toEqual(["days", "declined", "firsts", "quick", "version"]);
    expect(Object.keys(saved.days[0]!).sort()).toEqual(["active", "day", "meeting", "sent", "typing", "zone"]);
    expect(saved.firsts.every((first) => (first as { day: string }).day >= saved.days[0]!.day)).toBe(true);
  });

  it("keeps records by calendar days for an owner who comes 2 days a week for 40 weeks", () => {
    const s = setup({ start: "2026-01-05T09:00:00Z" });
    for (let week = 0; week < 40; week += 1) {
      for (const offset of [0, 3]) {
        s.set(new Date(Date.parse("2026-01-05T09:00:00Z") + (week * 7 + offset) * 24 * HOUR).toISOString());
        s.rhythm.notified(s.now());
        s.advance(MINUTE);
        s.rhythm.ping();
        s.rhythm.sent("bot-a", s.now());
      }
    }
    s.rhythm.flush();
    const saved = s.file() as { days: Array<{ day: string }>; firsts: Array<{ day: string }>; quick: Array<{ day: string }> };
    const cutoff = new Date(s.now() - 59 * 24 * HOUR).toISOString().slice(0, 10);
    expect(saved.days.length).toBeGreaterThan(0);
    expect(saved.days.length).toBeLessThanOrEqual(18);
    expect([...saved.days, ...saved.firsts, ...saved.quick].every((one) => one.day >= cutoff)).toBe(true);
  });

  it("drops a saved wait with no day when it loads, and a record older than 59 days", () => {
    const dir = mkdtempSync(join(tmpdir(), "seira-rhythm-"));
    dirs.push(dir);
    const old = { day: "2026-09-01", active: "0".repeat(24), typing: "0".repeat(24), meeting: "0".repeat(24), sent: Array.from({ length: 24 }, () => 0) };
    writeFileSync(join(dir, RHYTHM_FILE), JSON.stringify({ version: 1, days: [old], firsts: [{ day: "2026-09-01", botId: "bot-a", minute: 10 }], quick: [{ hour: 9, seconds: 20 }, { day: "2026-12-01", hour: 9, seconds: 30 }], declined: [] }));
    const s = setup({ dir });
    s.rhythm.ping();
    s.rhythm.flush();
    const saved = s.file();
    expect(saved.days.map((one) => one.day)).toEqual(["2026-12-03"]);
    expect(saved.firsts).toEqual([]);
    expect(saved.quick).toEqual([{ day: "2026-12-01", hour: 9, seconds: 30 }]);
  });

  it("writes the cleaned file when only undated waits were dropped on load", () => {
    const dir = mkdtempSync(join(tmpdir(), "seira-rhythm-"));
    dirs.push(dir);
    writeFileSync(join(dir, RHYTHM_FILE), `${JSON.stringify({ version: 1, days: [], firsts: [], quick: [{ hour: 9, seconds: 20 }], declined: [] })}\n`);
    const s = setup({ dir, enabled: false });
    s.rhythm.maintain();
    expect(s.file().quick).toEqual([]);
  });

  it("keeps the slot of the day's morning brief once", () => {
    const s = setup();
    s.rhythm.briefPosted(s.now());
    s.advance(HOUR);
    s.rhythm.briefPosted(s.now());
    s.rhythm.flush();
    // 09:20 is slot 21.
    expect((s.file().days[0] as { brief?: number }).brief).toBe(21);
  });

  it("keeps the days across a restart", () => {
    const first = setup();
    first.rhythm.ping("typing");
    first.rhythm.flush();
    const again = setup({ dir: first.dir });
    expect(again.rhythm.view()!.today[21]).toBe("t");
  });

  it("records nothing where it is off", () => {
    const s = setup({ enabled: false });
    s.rhythm.ping();
    s.rhythm.sent("bot-a");
    s.rhythm.meetings([{ start: s.now(), end: s.now() + HOUR }]);
    expect(s.rhythm.view()).toBeNull();
    expect(s.rhythm.ready()).toBe(false);
    expect(existsSync(join(s.dir, RHYTHM_FILE))).toBe(false);
  });
});

describe("the owner's rhythm: statistics", () => {
  // 3 December 2026 is a Thursday.
  const WEEKDAYS = ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27"];
  const WEEKEND = ["2026-11-21", "2026-11-22", "2026-11-28", "2026-11-29"];
  const FIRSTS = ["08:30", "08:45", "09:00", "09:15", "09:00"];

  it("gives the median first and last active minute, weekdays and weekends apart when each has 3 days", () => {
    const s = setup();
    WEEKDAYS.forEach((day, index) => s.visit(day, FIRSTS[index]!, "21:30"));
    WEEKEND.forEach((day, index) => s.visit(day, ["10:00", "10:30", "11:00", "11:00"][index]!, "20:00"));
    s.set("2026-12-03T12:00:00Z");
    const view = s.rhythm.view()!;
    expect(view.firstActive).toEqual({ weekday: 9 * 60, weekend: 10 * 60 + 45, weekdayDays: 5, weekendDays: 4 });
    // The last active slot ends 15 minutes after the last ping.
    expect(view.lastActive).toEqual({ weekday: 21 * 60 + 45, weekend: 20 * 60 + 15, weekdayDays: 5, weekendDays: 4 });
  });

  it("joins weekdays and weekends when one kind has fewer than 3 days", () => {
    const s = setup();
    WEEKDAYS.forEach((day, index) => s.visit(day, FIRSTS[index]!, "21:30"));
    s.visit("2026-11-28", "12:00", "20:00");
    s.set("2026-12-03T12:00:00Z");
    const view = s.rhythm.view()!;
    expect(view.firstActive).toEqual({ weekday: 9 * 60, weekend: 9 * 60, weekdayDays: 5, weekendDays: 1 });
  });

  it("is ready after 5 valid days of the last 14, counts only days with 4 active slots, and says how many days are left", () => {
    const s = setup();
    s.visit("2026-11-23", "09:00", "11:00");
    s.visit("2026-11-24", "09:00", "11:00");
    s.visit("2026-11-25", "09:00", "11:00");
    s.visit("2026-11-26", "09:00", "11:00");
    s.visit("2026-11-27", "09:00", "09:30");
    s.set("2026-12-03T12:00:00Z");
    expect(s.rhythm.view()).toMatchObject({ daysCounted: 4, daysLeft: 1 });
    expect(s.rhythm.ready()).toBe(false);
    s.visit("2026-11-30", "09:00", "11:00");
    s.set("2026-12-03T12:00:00Z");
    expect(s.rhythm.view()).toMatchObject({ daysCounted: 5, daysLeft: 0 });
    expect(s.rhythm.ready()).toBe(true);
  });

  it("does not count a valid day older than 14 days toward being ready", () => {
    const s = setup();
    for (const day of ["2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-16"]) s.visit(day, "09:00", "11:00");
    s.set("2026-12-03T12:00:00Z");
    expect(s.rhythm.view()).toMatchObject({ daysCounted: 0, daysLeft: 5 });
  });

  it("names the 3 hours with the most messages, the hours meetings fill, and a heatmap of the share of days active", () => {
    const s = setup();
    for (const day of WEEKDAYS) {
      s.visit(day, "09:00", "11:00");
      for (const [hour, count] of [[9, 4], [10, 2], [14, 3], [16, 1]] as const) for (let n = 0; n < count; n += 1) s.rhythm.sent("bot-a", Date.parse(`${day}T${String(hour).padStart(2, "0")}:05:00Z`));
      s.set(`${day}T09:00:00Z`);
      s.rhythm.meetings([{ start: Date.parse(`${day}T13:00:00Z`), end: Date.parse(`${day}T14:00:00Z`) }]);
    }
    s.set("2026-12-03T12:00:00Z");
    const view = s.rhythm.view()!;
    expect(view.busyHours).toEqual([9, 10, 14]);
    expect(view.meetingHours).toEqual([13]);
    expect(view.heatmap).toHaveLength(7);
    expect(view.heatmap[1]).toHaveLength(24);
    expect(view.heatmap[1]![9]).toBe(1);
    expect(view.heatmap[1]![10]).toBe(1);
    expect(view.heatmap[1]![3]).toBe(0);
    expect(view.heatmap[0]![9]).toBe(0);
  });

  it("names the hours meetings usually fill after meetings were read on enough days", () => {
    const s = setup({ start: "2026-12-01T09:00:00Z" });
    for (const day of ["2026-12-01", "2026-12-02", "2026-12-03"]) {
      s.set(`${day}T12:00:00Z`);
      s.rhythm.ping();
      s.visit(day, "09:00", "11:00");
      s.set(`${day}T09:00:00Z`);
      s.rhythm.meetings([{ start: Date.parse(`${day}T15:00:00Z`), end: Date.parse(`${day}T16:30:00Z`) }]);
    }
    expect(s.rhythm.view()!.meetingHours).toEqual([15, 16]);
  });

  it("names the 3 hours of fastest replies, from hours with at least 3 samples", () => {
    const s = setup({ start: "2026-12-03T00:00:00Z" });
    const reply = (hour: number, seconds: number, times = 1) => {
      for (let n = 0; n < times; n += 1) {
        s.set(`2026-12-0${1 + n}T${String(hour).padStart(2, "0")}:00:00Z`);
        s.rhythm.notified(s.now());
        s.advance(seconds * 1000);
        s.rhythm.ping();
      }
    };
    reply(9, 20, 3);
    reply(14, 600, 3);
    reply(20, 120, 3);
    reply(23, 3000, 3);
    reply(11, 5, 2);
    expect(s.rhythm.view()!.quickHours).toEqual([9, 14, 20]);
  });

  it("forgets every day and keeps what was turned down, written at once", () => {
    const s = setup();
    s.visit("2026-12-03", "09:00", "11:00");
    s.rhythm.sent("bot-a", s.now());
    s.rhythm.decline("habit:bot-a");
    s.rhythm.forget();
    expect(s.file()).toMatchObject({ days: [], firsts: [], quick: [], declined: ["habit:bot-a"] });
    expect(s.rhythm.view()).toMatchObject({ daysCounted: 0, daysLeft: 5 });
    expect(setup({ dir: s.dir }).rhythm.declined("habit:bot-a")).toBe(true);
  });

  it("reports a failed save of forget, keeps the erase in memory, and writes the empty state on the next flush", () => {
    const failing = { on: true };
    const s = setup({ failing });
    s.visit("2026-12-03", "09:00", "11:00");
    failing.on = false;
    s.rhythm.flush();
    expect(s.file().days).toHaveLength(1);
    failing.on = true;
    expect(s.rhythm.forget()).toBe(false);
    expect(s.rhythm.view()).toMatchObject({ daysCounted: 0 });
    expect(s.file().days).toHaveLength(1);
    failing.on = false;
    s.rhythm.flush();
    expect(s.file().days).toEqual([]);
    expect(setup({ dir: s.dir }).rhythm.view()).toMatchObject({ daysCounted: 0 });
  });

  it("reports a failed save of restore, and a later flush writes what was put back", () => {
    const failing = { on: false };
    const s = setup({ failing });
    s.visit("2026-12-03", "09:00", "11:00");
    s.set("2026-12-03T11:00:00Z");
    expect(s.rhythm.forget()).toBe(true);
    failing.on = true;
    expect(s.rhythm.restore()).toBe("unsaved");
    failing.on = false;
    s.rhythm.flush();
    expect(s.file().days).toHaveLength(1);
  });

  it("puts back what was forgotten within 30 seconds, and writes it", () => {
    const s = setup();
    s.visit("2026-12-03", "09:00", "11:00");
    s.set("2026-12-03T11:00:00Z");
    s.rhythm.forget();
    s.advance(29_000);
    expect(s.rhythm.restore()).toBe("restored");
    expect(s.file().days).toHaveLength(1);
    expect(s.rhythm.view()!.today.replaceAll("-", "")).not.toBe("");
    expect(s.rhythm.restore()).toBe("none");
  });

  it("drops the undo copy after 30 seconds by itself, with no other action", () => {
    vi.useFakeTimers();
    try {
      const s = setup();
      s.visit("2026-12-03", "09:00", "11:00");
      s.rhythm.forget();
      vi.advanceTimersByTime(29_000);
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(1_000);
      expect(vi.getTimerCount()).toBe(0);
      expect(s.rhythm.restore()).toBe("none");
      expect(s.file().days).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps 60 local days with no activity: maintain drops older days and firsts and writes at once", () => {
    const s = setup();
    s.visit("2026-11-30", "09:00", "11:00");
    s.rhythm.sent("bot-a", Date.parse("2026-11-30T09:00:00Z"));
    s.visit("2026-09-20", "09:00", "11:00");
    s.rhythm.sent("bot-a", Date.parse("2026-09-20T09:00:00Z"));
    s.rhythm.flush();
    expect(s.file().days.map((one) => one.day)).toEqual(["2026-09-20", "2026-11-30"]);
    s.set("2026-12-03T09:00:00Z");
    s.rhythm.maintain();
    expect(s.file().days.map((one) => one.day)).toEqual(["2026-11-30"]);
    expect(s.file().firsts).toEqual([{ day: "2026-11-30", botId: "bot-a", minute: 300 }]);
    expect(setup({ dir: s.dir }).rhythm.view()).toMatchObject({ daysCounted: 1 });
  });

  it("writes nothing from maintain when nothing is old, or where nothing is recorded", () => {
    const s = setup();
    s.visit("2026-12-03", "09:00", "10:00");
    s.rhythm.flush();
    writeFileSync(join(s.dir, RHYTHM_FILE), `${readFileSync(join(s.dir, RHYTHM_FILE), "utf8")}\n`);
    const before = readFileSync(join(s.dir, RHYTHM_FILE), "utf8");
    s.rhythm.maintain();
    expect(readFileSync(join(s.dir, RHYTHM_FILE), "utf8")).toBe(before);
    const off = setup({ enabled: false });
    off.rhythm.maintain();
    expect(existsSync(join(off.dir, RHYTHM_FILE))).toBe(false);
  });

  it("refuses a restore at exactly 30 seconds", () => {
    const s = setup();
    s.visit("2026-12-03", "09:00", "11:00");
    s.rhythm.forget();
    s.advance(30_000);
    expect(s.rhythm.restore()).toBe("none");
    expect(s.file().days).toEqual([]);
  });

  it("shows no learned days at once after forget", () => {
    const s = setup();
    s.visit("2026-12-02", "09:00", "11:00");
    s.visit("2026-12-03", "09:00", "11:00");
    expect(s.rhythm.view()!.daysCounted).toBeGreaterThan(0);
    s.rhythm.forget();
    expect(s.rhythm.view()!.daysCounted).toBe(0);
  });

  it("drops a day past the window from the file on maintain, and retries after a failed write", () => {
    const dir = mkdtempSync(join(tmpdir(), "seira-rhythm-"));
    dirs.push(dir);
    writeOld(dir, ["2026-10-04", "2026-12-02"]);
    const failing = { on: true };
    const s = setup({ dir, failing });
    s.rhythm.maintain();
    expect(s.file().days.map((one) => one.day)).toEqual(["2026-10-04", "2026-12-02"]);
    failing.on = false;
    s.rhythm.maintain();
    expect(s.file().days.map((one) => one.day)).toEqual(["2026-12-02"]);
  });

  it("drops a day past the window on maintain with the writer working", () => {
    const dir = mkdtempSync(join(tmpdir(), "seira-rhythm-"));
    dirs.push(dir);
    writeOld(dir, ["2026-10-04", "2026-12-02"]);
    const s = setup({ dir });
    s.rhythm.maintain();
    expect(s.file().days.map((one) => one.day)).toEqual(["2026-12-02"]);
  });

  it("drops a day past the window on maintain where nothing is recorded now", () => {
    const dir = mkdtempSync(join(tmpdir(), "seira-rhythm-"));
    dirs.push(dir);
    writeOld(dir, ["2026-10-04", "2026-12-02"]);
    const s = setup({ dir, enabled: false });
    s.rhythm.maintain();
    expect(s.file().days.map((one) => one.day)).toEqual(["2026-12-02"]);
  });

  it("does not restore after 30 seconds or with nothing forgotten, and changes nothing", () => {
    const s = setup();
    expect(s.rhythm.restore()).toBe("none");
    s.visit("2026-12-03", "09:00", "11:00");
    s.rhythm.forget();
    s.advance(31_000);
    expect(s.rhythm.restore()).toBe("none");
    expect(s.file().days).toEqual([]);
  });
});

describe("the owner's rhythm: learning switch", () => {
  const record = (s: ReturnType<typeof setup>) => {
    s.rhythm.ping("typing");
    s.rhythm.sent("bot-a");
    s.rhythm.briefPosted();
    s.rhythm.meetings([{ start: Date.parse("2026-12-03T10:00:00Z"), end: Date.parse("2026-12-03T11:00:00Z") }]);
  };
  const days = (s: ReturnType<typeof setup>) => s.rhythm.view()!.daysCounted;

  it("is on by default and records nothing new while off", () => {
    const s = setup();
    expect(s.rhythm.learning()).toBe(true);
    expect(s.rhythm.setLearning(true)).toBe(true);
    s.visit("2026-12-03", "09:00", "10:00");
    s.rhythm.sent("bot-a");
    s.rhythm.flush();
    const kept = JSON.stringify(s.file().days[0]);
    expect(s.rhythm.setLearning(false)).toBe(true);
    expect(s.rhythm.learning()).toBe(false);
    record(s);
    s.rhythm.notified();
    s.advance(HOUR);
    s.rhythm.ping();
    s.rhythm.flush();
    expect(s.rhythm.view()!.paused).toBe(true);
    expect(s.file().days).toHaveLength(1);
    expect(JSON.stringify(s.file().days[0])).toBe(kept);
    expect(s.file().days[0]!.sent.reduce((a, b) => a + b, 0)).toBe(1);
    expect(s.file().firsts).toHaveLength(1);
    expect(s.file().quick).toEqual([]);
  });

  it("reads as not ready and gives no first messages while off", () => {
    const s = setup();
    for (const day of ["2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02"]) s.visit(day, "08:00", "12:00");
    s.set("2026-12-03T09:20:00Z");
    s.rhythm.sent("bot-a");
    expect(s.rhythm.ready()).toBe(true);
    expect(s.rhythm.firsts()).toHaveLength(1);
    s.rhythm.setLearning(false);
    expect(s.rhythm.ready()).toBe(false);
    expect(s.rhythm.firsts()).toEqual([]);
    s.rhythm.setLearning(true);
    expect(s.rhythm.ready()).toBe(true);
    expect(s.rhythm.firsts()).toHaveLength(1);
  });

  it("drops a pending wait when turned off", () => {
    const s = setup();
    s.rhythm.notified();
    s.rhythm.setLearning(false);
    s.rhythm.setLearning(true);
    s.advance(10 * MINUTE);
    s.rhythm.ping();
    s.rhythm.flush();
    expect(s.file().quick).toEqual([]);
  });

  it("survives a new instance, forget and restore", () => {
    const s = setup();
    s.visit("2026-12-03", "09:00", "11:00");
    s.rhythm.setLearning(false);
    expect(s.file()).toMatchObject({ paused: true });
    expect(setup({ dir: s.dir }).rhythm.learning()).toBe(false);
    expect(setup({ dir: s.dir }).rhythm.view()).toMatchObject({ paused: true, daysCounted: 0 });
    expect(s.rhythm.forget()).toBe(true);
    expect(s.rhythm.learning()).toBe(false);
    expect(s.file()).toMatchObject({ paused: true, days: [] });
    expect(s.rhythm.restore()).toBe("restored");
    expect(s.rhythm.learning()).toBe(false);
    expect(s.file()).toMatchObject({ paused: true });
    expect(s.file().days).toHaveLength(1);
  });

  it("loads a file without the flag as learning", () => {
    const s = setup();
    writeOld(s.dir, ["2026-12-02"]);
    const again = setup({ dir: s.dir });
    expect(again.rhythm.learning()).toBe(true);
    expect(again.rhythm.view()!.paused).toBeUndefined();
  });

  it("stays off when the save fails, and the next maintain saves it", () => {
    const failing = { on: false };
    const s = setup({ failing });
    s.visit("2026-12-03", "09:00", "10:00");
    s.rhythm.flush();
    failing.on = true;
    expect(s.rhythm.setLearning(false)).toBe(false);
    expect(s.rhythm.learning()).toBe(false);
    s.rhythm.sent("bot-a");
    expect(s.rhythm.firsts()).toEqual([]);
    expect(s.file()).not.toHaveProperty("paused");
    failing.on = false;
    s.rhythm.maintain();
    expect(s.file()).toMatchObject({ paused: true });
  });

  it("saves again when off is asked again after a failed save", () => {
    const failing = { on: true };
    const s = setup({ failing });
    expect(s.rhythm.setLearning(false)).toBe(false);
    failing.on = false;
    expect(s.rhythm.setLearning(false)).toBe(true);
    expect(s.file()).toMatchObject({ paused: true });
  });

  it("stays off when turning on cannot be saved", () => {
    const failing = { on: false };
    const s = setup({ failing });
    s.rhythm.setLearning(false);
    failing.on = true;
    expect(s.rhythm.setLearning(true)).toBe(false);
    expect(s.rhythm.learning()).toBe(false);
    s.rhythm.sent("bot-a");
    expect(s.rhythm.firsts()).toEqual([]);
    failing.on = false;
    s.rhythm.maintain();
    expect(s.file()).toMatchObject({ paused: true });
  });

  it("records again once turned on, and the kept days count", () => {
    const s = setup();
    s.visit("2026-12-02", "09:00", "11:00");
    s.set("2026-12-03T09:20:00Z");
    s.rhythm.setLearning(false);
    s.rhythm.ping();
    expect(days(s)).toBe(0);
    expect(s.rhythm.setLearning(true)).toBe(true);
    expect(s.rhythm.view()!.paused).toBeUndefined();
    s.visit("2026-12-03", "09:00", "11:00");
    s.rhythm.flush();
    expect(s.file().days).toHaveLength(2);
    expect(s.file()).not.toHaveProperty("paused");
    expect(days(s)).toBe(2);
  });

  it("still prunes old days while off", () => {
    const s = setup();
    writeOld(s.dir, ["2026-09-01", "2026-12-02"]);
    const again = setup({ dir: s.dir });
    again.rhythm.setLearning(false);
    again.set("2026-12-04T09:20:00Z");
    again.rhythm.maintain();
    expect(again.file().days.map((one) => one.day)).toEqual(["2026-12-02"]);
  });

  it("shows a failed off as unsaved, and a same-state retry saves it", () => {
    const failing = { on: true };
    const s = setup({ failing });
    expect(s.rhythm.setLearning(false)).toBe(false);
    expect(s.rhythm.view()).toMatchObject({ paused: true, pausedUnsaved: true });
    failing.on = false;
    expect(s.rhythm.setLearning(false)).toBe(true);
    expect(s.rhythm.view()!.pausedUnsaved).toBeUndefined();
    expect(setup({ dir: s.dir }).rhythm.learning()).toBe(false);
  });

  it("does not show a saved pause as unsaved, also after a load", () => {
    const s = setup();
    s.rhythm.setLearning(false);
    expect(s.rhythm.view()!.pausedUnsaved).toBeUndefined();
    expect(setup({ dir: s.dir }).rhythm.view()!.pausedUnsaved).toBeUndefined();
  });

  it("sends no learned times while paused, and shows the kept days again after on", () => {
    const s = setup();
    for (const day of ["2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02"]) s.visit(day, "08:00", "12:00");
    s.set("2026-12-03T09:20:00Z");
    s.rhythm.sent("bot-a");
    expect(s.rhythm.view()!.firstActive).toBeDefined();
    s.rhythm.setLearning(false);
    const view = s.rhythm.view()!;
    expect(view.daysCounted).toBe(0);
    for (const key of ["firstActive", "lastActive", "quickHours", "busyHours", "meetingHours"] as const) expect(view[key]).toBeUndefined();
    expect(view.heatmap.every((row) => row.every((share) => share === 0))).toBe(true);
    expect(view.today).toBe("-".repeat(96));
    s.rhythm.setLearning(true);
    expect(s.rhythm.view()!.daysCounted).toBeGreaterThan(0);
    expect(s.rhythm.view()!.firstActive).toBeDefined();
  });

  it.each(["not json", '{"version":2,"days":"x"}'])("keeps an invalid file during maintenance (%s)", (invalid) => {
    const s = setup();
    const path = join(s.dir, RHYTHM_FILE);
    writeFileSync(path, invalid);
    const again = setup({ dir: s.dir });
    expect(again.rhythm.learning()).toBe(false);
    expect(again.rhythm.view()).toMatchObject({ paused: true, pausedUnsaved: true });
    again.rhythm.maintain();
    again.rhythm.flush();
    expect(readFileSync(path, "utf8")).toBe(invalid);
    expect(again.rhythm.setLearning(false)).toBe(true);
    expect(again.file()).toMatchObject({ paused: true });
    expect(again.rhythm.view()!.pausedUnsaved).toBeUndefined();
  });

  it("keeps existing data after EACCES and reloads it before saving an explicit Off", () => {
    const s = setup();
    writeOld(s.dir, ["2026-12-02"]);
    const original = s.file();
    let readable = false;
    const rhythm = createOwnerRhythm({
      dataDir: s.dir, now: s.now, enabled: () => true, timeZone: () => "UTC",
      readFile: (path, encoding) => {
        if (!readable) throw Object.assign(new Error("permission denied"), { code: "EACCES" });
        return readFileSync(path, encoding);
      },
    });
    expect(rhythm.learning()).toBe(false);
    expect(rhythm.view()).toMatchObject({ paused: true, pausedUnsaved: true });
    rhythm.maintain();
    rhythm.flush();
    expect(rhythm.setLearning(false)).toBe(false);
    expect(s.file()).toEqual(original);
    readable = true;
    expect(rhythm.setLearning(false)).toBe(true);
    expect(s.file()).toEqual({ ...original, paused: true });
    expect(setup({ dir: s.dir }).rhythm.learning()).toBe(false);
  });

  const flaky = (dir: string, now: () => number) => {
    const read = { ok: false };
    const rhythm = createOwnerRhythm({
      dataDir: dir, now, enabled: () => true, timeZone: () => "UTC",
      readFile: (path, encoding) => {
        if (!read.ok) throw Object.assign(new Error("input/output error"), { code: "EIO" });
        return readFileSync(path, encoding);
      },
    });
    return { rhythm, read };
  };

  it("restores the real data on undo after a startup read error, once the file recovers", () => {
    const s = setup();
    writeOld(s.dir, ["2026-12-02"]);
    const original = s.file();
    const { rhythm, read } = flaky(s.dir, s.now);
    expect(rhythm.forget()).toBe(false);
    expect(rhythm.restore()).toBe("none");
    expect(s.file()).toEqual(original);
    rhythm.decline("bot-a");
    read.ok = true;
    expect(rhythm.forget()).toBe(true);
    expect(s.file().days).toEqual([]);
    expect(s.file().declined).toContain("bot-a");
    expect(rhythm.restore()).toBe("restored");
    expect(s.file().days).toEqual(original.days);
  });

  it("moves an invalid file aside on forget and offers no undo for data that was never loaded", () => {
    const s = setup();
    const path = join(s.dir, RHYTHM_FILE);
    writeFileSync(path, "not json");
    const again = setup({ dir: s.dir });
    expect(again.rhythm.forget()).toBe(true);
    expect(again.rhythm.restorable()).toBe(false);
    const asides = readdirSync(s.dir).filter((name) => name.startsWith(`${RHYTHM_FILE}.invalid`));
    expect(asides).toHaveLength(1);
    expect(readFileSync(join(s.dir, asides[0]!), "utf8")).toBe("not json");
    expect(again.rhythm.restore()).toBe("none");
    expect(again.file().days).toEqual([]);
  });

  it("never replaces an earlier invalid copy: both stay with their bytes", () => {
    const s = setup();
    const path = join(s.dir, RHYTHM_FILE);
    const first = join(s.dir, `${RHYTHM_FILE}.invalid-${s.now()}`);
    writeFileSync(first, "old copy");
    writeFileSync(path, "new bad");
    expect(setup({ dir: s.dir }).rhythm.forget()).toBe(true);
    expect(readFileSync(first, "utf8")).toBe("old copy");
    const copies = readdirSync(s.dir).filter((name) => name.startsWith(`${RHYTHM_FILE}.invalid`) && join(s.dir, name) !== first);
    expect(copies.map((name) => readFileSync(join(s.dir, name), "utf8"))).toEqual(["new bad"]);
  });

  describe("when an invalid file cannot be set aside", () => {
    const bad = (extra: Partial<Parameters<typeof createOwnerRhythm>[0]> = {}) => {
      const s = setup();
      const path = join(s.dir, RHYTHM_FILE);
      writeFileSync(path, "bad bytes");
      const held = join(s.dir, `${RHYTHM_FILE}.invalid-${s.now()}`);
      writeFileSync(held, "held copy");
      const rhythm = createOwnerRhythm({ dataDir: s.dir, now: s.now, enabled: () => true, timeZone: () => "UTC", ...extra });
      const names = () => readdirSync(s.dir).filter((name) => name.includes(".invalid")).sort();
      const check = () => {
        expect(rhythm.forget()).toBe(false);
        expect(rhythm.restorable()).toBe(false);
        expect(rhythm.restore()).toBe("none");
        expect(readFileSync(path, "utf8")).toBe("bad bytes");
        expect(readFileSync(held, "utf8")).toBe("held copy");
      };
      return { s, path, held, names, check };
    };

    it("fails and changes nothing when no free copy name is left", () => {
      const one = bad();
      for (let attempt = 1; attempt < 100; attempt += 1) writeFileSync(`${one.held}-${attempt}`, `copy ${attempt}`);
      const before = one.names();
      one.check();
      expect(one.names()).toEqual(before);
      expect(readFileSync(`${one.held}-7`, "utf8")).toBe("copy 7");
    });

    it("fails and changes nothing when the hard link cannot be made", () => {
      const one = bad({ linkFile: () => { throw Object.assign(new Error("not permitted"), { code: "EPERM" }); } });
      one.check();
      expect(one.names()).toEqual([`${RHYTHM_FILE}.invalid-${one.s.now()}`]);
    });

    it("fails, keeps the original and drops its own copy when the original cannot be removed", () => {
      const one = bad({ removeFile: () => { throw Object.assign(new Error("busy"), { code: "EBUSY" }); } });
      one.check();
      expect(one.names()).toEqual([`${RHYTHM_FILE}.invalid-${one.s.now()}`]);
    });
  });

  it("reports restorable only while a forget holds data", () => {
    const s = setup();
    writeOld(s.dir, ["2026-12-02"]);
    const again = setup({ dir: s.dir });
    expect(again.rhythm.restorable()).toBe(false);
    again.rhythm.forget();
    expect(again.rhythm.restorable()).toBe(true);
    again.rhythm.restore();
    expect(again.rhythm.restorable()).toBe(false);
  });

  it("leaves an unreadable file alone on forget and offers no undo", () => {
    const s = setup();
    writeOld(s.dir, ["2026-12-02"]);
    const original = s.file();
    const { rhythm } = flaky(s.dir, s.now);
    expect(rhythm.forget()).toBe(false);
    expect(rhythm.restore()).toBe("none");
    expect(s.file()).toEqual(original);
    expect(readdirSync(s.dir).some((name) => name.includes(".invalid"))).toBe(false);
  });

  it("still restores loaded data after a forget on a valid file", () => {
    const s = setup();
    writeOld(s.dir, ["2026-12-02"]);
    const again = setup({ dir: s.dir });
    expect(again.rhythm.forget()).toBe(true);
    expect(again.file().days).toEqual([]);
    expect(again.rhythm.restore()).toBe("restored");
    expect(again.file().days.map((one) => one.day)).toEqual(["2026-12-02"]);
  });

  it("loads a file that recovers during maintenance, keeps learning off and applies the 60-day limit", () => {
    const s = setup();
    writeOld(s.dir, ["2026-01-01", "2026-12-02"]);
    const { rhythm, read } = flaky(s.dir, s.now);
    rhythm.maintain();
    expect(s.file().days.map((one) => one.day)).toEqual(["2026-01-01", "2026-12-02"]);
    read.ok = true;
    rhythm.maintain();
    expect(rhythm.learning()).toBe(false);
    expect(s.file().days.map((one) => one.day)).toEqual(["2026-12-02"]);
    expect(s.file()).toMatchObject({ paused: true });
  });

  it("never overwrites a file that stays invalid during maintenance", () => {
    const s = setup();
    const path = join(s.dir, RHYTHM_FILE);
    writeFileSync(path, "not json");
    const again = setup({ dir: s.dir });
    again.rhythm.maintain();
    again.rhythm.flush();
    expect(readFileSync(path, "utf8")).toBe("not json");
  });

  it("loads the last saved choice after restarting before a failed Off can be retried", () => {
    const failing = { on: false };
    const s = setup({ failing });
    s.rhythm.ping();
    failing.on = true;
    expect(s.rhythm.setLearning(false)).toBe(false);
    expect(s.rhythm.view()).toMatchObject({ paused: true, pausedUnsaved: true });
    const restarted = setup({ dir: s.dir });
    expect(restarted.rhythm.learning()).toBe(true);
    expect(restarted.rhythm.view()).not.toHaveProperty("pausedUnsaved");
  });
});
