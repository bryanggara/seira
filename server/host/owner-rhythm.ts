// When the owner of a personal install or a personal Cloud is around, kept as times only: which 15-minute slots of each
// local day were active, typing or in a meeting, how many messages went out each hour, the minute of the first message
// to each bot, and how long the owner took to come back after Seira's notices. Never a word they wrote. rhythm.json
// keeps 60 days and is written at most once a minute; forgetting is written at once. The owner can turn learning off: nothing new is
// recorded and none of what was kept is used until it is turned on again.
import { linkSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import type { PresenceState, RhythmView } from "../../shared/briefing.ts";
import { writeFileAtomic } from "../atomic.ts";
import { validZone } from "./check-plan.ts";
import { clockPoint, emptyDay, MAX_DAYS, shiftDay, SLOT_MINUTES, SLOTS, summarize, withSlot, type FirstAsk, type QuickSample, type RhythmData, type RhythmDay, type Summary } from "./owner-rhythm-stats.ts";

export const RHYTHM_FILE = "rhythm.json";
const MINUTE = 60_000;
const MAX_QUICK = 300;
const MAX_FIRSTS = 900;
const MAX_DECLINED = 5000;
const SLOW_REPLY_MS = 12 * 60 * MINUTE;
const RESTORE_MS = 30_000;

const mask = z.string().regex(/^[0-9a-f]{24}$/);
const stateSchema = z.object({
  version: z.literal(1),
  days: z.array(z.object({
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), zone: z.string().max(128).optional(), active: mask, typing: mask, meeting: mask,
    sent: z.array(z.number().int().nonnegative().max(100_000)).length(24), brief: z.number().int().min(0).max(SLOTS - 1).optional(),
  })).max(MAX_DAYS),
  firsts: z.array(z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), botId: z.string().min(1).max(512), minute: z.number().int().min(0).max(1439) })).max(MAX_FIRSTS),
  quick: z.array(z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), hour: z.number().int().min(0).max(23), seconds: z.number().int().min(0).max(SLOW_REPLY_MS / 1000) })).max(MAX_QUICK),
  /** Suggestions the owner turned down. Never pruned: a turned-down suggestion stays gone. */
  declined: z.array(z.string().min(1).max(600)).max(MAX_DECLINED),
  /** The owner turned learning off. Absent means learning; an unusable file starts with learning off. */
  paused: z.literal(true).optional(),
});
type State = Omit<z.infer<typeof stateSchema>, "quick"> & { quick: QuickSample[] };
type Erased = Pick<State, "days" | "firsts" | "quick">;
const mergeDay = (old: RhythmDay, fresh: RhythmDay): RhythmDay => {
  const brief = old.brief ?? fresh.brief;
  return {
    ...old, active: orMask(old.active, fresh.active), typing: orMask(old.typing, fresh.typing), meeting: orMask(old.meeting, fresh.meeting),
    sent: old.sent.map((count, hour) => Math.max(count, fresh.sent[hour]!)), ...(brief !== undefined ? { brief } : {}),
  };
};
const orMask = (a: string, b: string): string => (BigInt(`0x${a}`) | BigInt(`0x${b}`)).toString(16).padStart(24, "0");

export interface OwnerRhythmDeps {
  dataDir: string;
  now?: () => number;
  /** The person's zone; undefined reads as UTC. */
  timeZone(): string | undefined;
  /** False on a Team Cloud and a hosted workspace: nothing is recorded there. */
  enabled(): boolean;
  /** The file writer; the atomic one by default. */
  writeFile?: (path: string, data: string, options: { mode: number }) => void;
  readFile?: (path: string, encoding: "utf8") => string;
  /** Hard link, and removal of the original, used to set an invalid file aside. */
  linkFile?: (existing: string, copy: string) => void;
  removeFile?: (path: string) => void;
}

export function createOwnerRhythm(deps: OwnerRhythmDeps) {
  const now = deps.now ?? Date.now;
  const file = join(deps.dataDir, RHYTHM_FILE);
  let state: State = { version: 1, days: [], firsts: [], quick: [], declined: [] };
  const keepFrom = (today: string, margin = 0): string => shiftDay(today, -(MAX_DAYS - 1 + margin));
  const pruned = (from: string, data: State): State => ({
    ...data, days: data.days.filter((one) => one.day >= from), firsts: data.firsts.filter((one) => one.day >= from), quick: data.quick.filter((one) => one.day >= from),
  });
  let dirty = false;
  let pauseSaved = false;
  let unreadAtStart = false;
  const lost = (before: State, after: State): boolean => before.days.length !== after.days.length || before.firsts.length !== after.firsts.length || before.quick.length !== after.quick.length;
  const load = () => {
    let raw: string;
    try {
      raw = (deps.readFile ?? readFileSync)(file, "utf8");
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? { kind: "missing" as const } : { kind: "unreadable" as const };
    }
    try {
      const parsed = stateSchema.safeParse(JSON.parse(raw));
      if (parsed.success) return { kind: "loaded" as const, data: parsed.data };
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    return { kind: "invalid" as const };
  };
  const useLoaded = (saved: z.infer<typeof stateSchema>): void => {
    const quick = saved.quick.flatMap((one) => (one.day ? [{ ...one, day: one.day }] : []));
    const loaded: State = { ...saved, quick };
    state = pruned(keepFrom(clockPoint(now(), undefined).day, 1), loaded);
    dirty = lost(loaded, state) || quick.length !== saved.quick.length;
    pauseSaved = state.paused === true;
  };
  const initial = load();
  if (initial.kind === "loaded") {
    useLoaded(initial.data);
  } else if (initial.kind !== "missing") {
    state = { ...state, paused: true };
    unreadAtStart = true;
    console.warn(`rhythm: ${file} is ${initial.kind}; starting with learning off`);
  }
  /** Keeps an invalid file under a free name next to it. It never replaces an earlier copy: a name in use is skipped, and if no name is free nothing changes. */
  const setAside = (): boolean => {
    const stamp = now();
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const copy = `${file}.invalid-${stamp}${attempt ? `-${attempt}` : ""}`;
      try {
        (deps.linkFile ?? linkSync)(file, copy);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
        return false;
      }
      try { (deps.removeFile ?? unlinkSync)(file); return true; } catch { try { unlinkSync(copy); } catch { /* the copy stays: both names hold the same bytes */ } return false; }
    }
    return false;
  };
  const recover = (acceptInvalid: boolean): boolean => {
    if (!unreadAtStart) return true;
    const saved = load();
    if (saved.kind === "unreadable" || (saved.kind === "invalid" && !acceptInvalid)) return false;
    if (saved.kind === "invalid" && !setAside()) return false;
    if (saved.kind === "loaded") {
      const asked = state.declined;
      useLoaded(saved.data);
      state = { ...state, paused: true, declined: [...new Set([...state.declined, ...asked])].slice(0, MAX_DECLINED) };
      dirty = true;
      revision += 1;
      memo = undefined;
    }
    unreadAtStart = false;
    return true;
  };
  let erased: { at: number; data: Erased } | undefined;
  let erasedTimer: ReturnType<typeof setTimeout> | undefined;
  const dropErased = (): void => {
    clearTimeout(erasedTimer);
    erasedTimer = undefined;
    erased = undefined;
  };
  let wroteAt: number | undefined;
  /** The first notice of Seira's that the owner has not come back to yet. */
  let pending: number | undefined;

  const write = (): boolean => {
    if (unreadAtStart) return false;
    wroteAt = now();
    try {
      (deps.writeFile ?? writeFileAtomic)(file, `${JSON.stringify(state)}\n`, { mode: 0o600 });
      dirty = false;
      pauseSaved = state.paused === true;
      return true;
    } catch (error) {
      dirty = true;
      console.warn(`rhythm: could not save ${file}: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  };
  const changed = (): void => {
    revision += 1;
    dirty = true;
    if (wroteAt === undefined || now() - wroteAt >= MINUTE) write();
  };

  const zone = (): string => validZone(deps.timeZone()) ?? "UTC";
  const point = (at = now()) => clockPoint(at, zone());

  function dayRecord(day: string): RhythmDay {
    const found = state.days.find((one) => one.day === day);
    if (found) return found;
    const made = emptyDay(day, zone());
    state = pruned(keepFrom(day), { ...state, days: [...state.days, made].sort((a, b) => a.day.localeCompare(b.day)).slice(-MAX_DAYS) });
    const oldest = state.days[0]!.day;
    state.firsts = state.firsts.filter((first) => first.day >= oldest);
    return state.days.find((one) => one.day === day)!;
  }

  const settle = (at: number): void => {
    if (pending === undefined || at <= pending) return;
    const waited = at - pending;
    if (waited <= SLOW_REPLY_MS) state.quick = [...state.quick, { day: point(at).day, hour: point(pending).hour, seconds: Math.round(waited / 1000) }].slice(-MAX_QUICK);
    pending = undefined;
  };

  const recording = (): boolean => deps.enabled() && !state.paused;
  const data = (): RhythmData => ({ days: state.days, firsts: state.firsts, quick: state.quick });
  /** Counts every change, so a summary is worked out again only when something changed. */
  let revision = 0;
  let memo: { revision: number; day: string; value: Summary } | undefined;
  const summary = (): Summary => {
    const day = point().day;
    if (memo?.revision !== revision || memo.day !== day) memo = { revision, day, value: summarize(data(), day) };
    return memo.value;
  };

  return {
    /** A presence ping of the owner. "away" marks nothing. */
    ping(presence: PresenceState = "active"): void {
      if (!recording() || presence === "away") return;
      const at = now(), here = point(at), slot = Math.floor(here.minute / SLOT_MINUTES);
      const day = dayRecord(here.day);
      day.active = withSlot(day.active, slot);
      if (presence === "typing") day.typing = withSlot(day.typing, slot);
      settle(at);
      changed();
    },
    /** The owner sent a message to a bot. */
    sent(botId: string, at = now()): void {
      if (!recording()) return;
      const here = point(at), day = dayRecord(here.day);
      day.sent[here.hour] = Math.min(100_000, day.sent[here.hour]! + 1);
      if (!state.firsts.some((first) => first.day === here.day && first.botId === botId)) state.firsts = [...state.firsts, { day: here.day, botId, minute: here.minute }].slice(-MAX_FIRSTS);
      changed();
    },
    /** The day's morning brief was posted: its slot is kept once, so the push is not read as the owner's arrival. */
    briefPosted(at = now()): void {
      if (!recording()) return;
      const here = point(at), day = dayRecord(here.day);
      if (day.brief !== undefined) return;
      day.brief = Math.floor(here.minute / SLOT_MINUTES);
      changed();
    },
    /** The brief read today's meetings: the slots they cover are meeting slots. */
    meetings(list: ReadonlyArray<{ start: number; end: number }>): void {
      if (!recording() || !list.length) return;
      const today = point().day, day = dayRecord(today);
      let marked = false;
      for (const meeting of list) {
        if (!Number.isFinite(meeting.start) || !Number.isFinite(meeting.end) || meeting.end <= meeting.start) continue;
        for (let at = meeting.start, steps = 0; at < meeting.end && steps <= SLOTS; at += SLOT_MINUTES * MINUTE, steps += 1) {
          const here = point(at);
          if (here.day !== today) continue;
          day.meeting = withSlot(day.meeting, Math.floor(here.minute / SLOT_MINUTES));
          marked = true;
        }
        const last = point(meeting.end - 1);
        if (last.day === today) {
          day.meeting = withSlot(day.meeting, Math.floor(last.minute / SLOT_MINUTES));
          marked = true;
        }
      }
      if (marked) changed();
    },
    /** Seira told the owner something (the brief, a message). The wait until they are next active becomes a sample. */
    notified(at = now()): void {
      if (recording() && pending === undefined) pending = at;
    },
    ready: (): boolean => recording() && summary().ready,
    summary,
    /** The wire view without the brief's time. Null where nothing is recorded. */
    view(): Omit<RhythmView, "morning"> | null {
      if (!deps.enabled()) return null;
      const zoneName = validZone(deps.timeZone());
      const { ready: _ready, ...rest } = state.paused ? summarize({ days: [], firsts: [], quick: [] }, point().day) : summary();
      return { ...(zoneName ? { timeZone: zoneName } : {}), ...rest, ...(state.paused ? { paused: true as const, ...(pauseSaved ? {} : { pausedUnsaved: true as const }) } : {}) };
    },
    /** False while the owner has learning turned off. */
    learning: (): boolean => !state.paused,
    /** Off holds at once in memory. If saving fails, the next `maintain` or `flush` retries; a restart reads the last saved choice. On holds only once saved. True when the requested state is saved. */
    setLearning(on: boolean): boolean {
      if (!recover(true)) return false;
      if (on === !state.paused) return dirty || (!on && !pauseSaved) ? write() : true;
      if (!on) {
        state = { ...state, paused: true };
        pending = undefined;
        revision += 1;
        memo = undefined;
        return write();
      }
      const before = state;
      const { paused: _paused, ...rest } = state;
      state = rest;
      if (write()) return true;
      state = before;
      return false;
    },
    /** The rhythm day of now, and the person's first messages to bots, for the habit suggestions. */
    today: (): string => point().day,
    firsts: (): readonly FirstAsk[] => (state.paused ? [] : state.firsts),
    declined: (key: string): boolean => state.declined.includes(key),
    decline(key: string): void {
      if (state.declined.includes(key) || state.declined.length >= MAX_DECLINED) return;
      state.declined = [...state.declined, key];
      write();
    },
    undecline(key: string): void {
      if (!state.declined.includes(key)) return;
      state.declined = state.declined.filter((one) => one !== key);
      write();
    },
    /** Erases every day, first message and wait at once, and keeps them in memory for 30 seconds for `restore`. Only data that was loaded or recorded can be restored: an invalid saved file is moved aside as `rhythm.json.invalid-<time>` (never over an earlier copy) and an unreadable one is left alone (false), so `restore` never reports data that was not loaded. What the owner turned down stays turned down. False when the save failed: the next `flush` tries again. */
    forget(): boolean {
      if (!recover(true)) return false;
      dropErased();
      const held = { at: now(), data: { days: state.days, firsts: state.firsts, quick: state.quick } };
      if (held.data.days.length || held.data.firsts.length || held.data.quick.length) {
        erased = held;
        erasedTimer = setTimeout(() => { if (erased === held) dropErased(); }, RESTORE_MS);
        erasedTimer.unref();
      }
      state = { ...state, days: [], firsts: [], quick: [] };
      pending = undefined;
      revision += 1;
      memo = undefined;
      return write();
    },
    /** True while `restore` has data to put back: `forget` erased something in the last 30 seconds. */
    restorable: (): boolean => erased !== undefined && now() - erased.at < RESTORE_MS,
    /** Puts back what `forget` erased in the last 30 seconds. "none", and no change, with nothing held or too late; "unsaved" when the save failed, and the next `flush` tries again. */
    restore(): "restored" | "none" | "unsaved" {
      const held = erased;
      dropErased();
      if (!held || now() - held.at >= RESTORE_MS) return "none";
      const days = [...held.data.days.map((old) => {
        const fresh = state.days.find((one) => one.day === old.day);
        return fresh ? mergeDay(old, fresh) : old;
      }), ...state.days.filter((one) => !held.data.days.some((old) => old.day === one.day))].sort((a, b) => a.day.localeCompare(b.day)).slice(-MAX_DAYS);
      const firsts = [...held.data.firsts, ...state.firsts.filter((one) => !held.data.firsts.some((old) => old.day === one.day && old.botId === one.botId))].slice(-MAX_FIRSTS);
      state = pruned(keepFrom(point().day), { ...state, days, firsts, quick: [...held.data.quick, ...state.quick].slice(-MAX_QUICK) });
      revision += 1;
      return write() ? "restored" : "unsaved";
    },
    /** Drops what is older than 60 local days, also where nothing is recorded now, and the undo copy of a forget older than 30 seconds. Writes if anything went or an earlier save failed. Runs without any activity of the owner. */
    maintain(): void {
      recover(false);
      if (erased && now() - erased.at >= RESTORE_MS) dropErased();
      const next = pruned(keepFrom(point().day), state);
      const removed = lost(state, next);
      if (removed) {
        state = next;
        revision += 1;
        dirty = true;
      }
      if (dirty) write();
    },
    flush: (): void => { if (dirty) write(); },
  };
}

export type OwnerRhythm = ReturnType<typeof createOwnerRhythm>;
