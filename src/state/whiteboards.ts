import { useEffect, useRef, useSyncExternalStore } from "react";

import type {
  Whiteboard, WhiteboardChanges, WhiteboardClaim, WhiteboardElement, WhiteboardElementInput, WhiteboardFrame, WhiteboardOp,
  WhiteboardSummary, WhiteboardWriteResult,
} from "../../shared/whiteboard";
import type { ServerFrame } from "../../shared/wire";
import { listenLiveFrames } from "@/lib/live-events";
import { api, ApiError } from "@/state/api";

export type WhiteboardNote = "refused" | "readOnly" | "failed";

export interface BoardView {
  status: "loading" | "ready" | "failed" | "gone";
  summary: WhiteboardSummary | null;
  page: string;
  elements: ReadonlyMap<string, WhiteboardElement>;
  seq: number;
  claims: readonly WhiteboardClaim[];
  /** Elements a bot changed in the last 2 seconds, by element id, with the bot that changed them. */
  marks: Readonly<Record<string, string>>;
  readOnly: boolean;
  note: WhiteboardNote | null;
}

export interface WriteOutcome {
  ok: boolean;
  result?: WhiteboardWriteResult;
}

const MARK_MS = 2_000;
const TYPING_GAP_MS = 10_000;
const SELF = { kind: "person", id: "you" } as const;

const LOADING: BoardView = {
  status: "loading", summary: null, page: "", elements: new Map(), seq: 0, claims: [], marks: {}, readOnly: false, note: null,
};

interface Pending {
  ops: readonly WhiteboardOp[];
  seen: Map<string, number | undefined>;
}

interface Entry {
  boardId: string;
  refs: number;
  view: BoardView;
  server: ReadonlyMap<string, WhiteboardElement>;
  writes: Pending[];
  own: Map<string, number>;
  at: Map<string, number>;
  syncing: boolean;
  pending: WhiteboardFrame[];
  queue: Promise<unknown>;
  markUntil: Map<string, number>;
  timer: ReturnType<typeof setTimeout> | null;
  lastTyping: Map<string, number>;
}

const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let stopLive: (() => void) | null = null;

const path = (boardId: string, rest = "") => `/api/whiteboards/${encodeURIComponent(boardId)}${rest}`;

function commit(entry: Entry, patch: Partial<BoardView>): void {
  entry.view = { ...entry.view, ...patch };
  for (const listener of listeners) listener();
}

function derive(entry: Entry, page = entry.view.page): ReadonlyMap<string, WhiteboardElement> {
  let elements = entry.server;
  for (const write of entry.writes) elements = optimistic(elements, write.ops, page);
  return elements;
}

function show(entry: Entry, patch: Partial<BoardView> = {}): void {
  commit(entry, { ...patch, elements: derive(entry, patch.page) });
}

function reschedule(entry: Entry): void {
  if (entry.timer !== null) clearTimeout(entry.timer);
  entry.timer = null;
  const times = [...entry.view.claims.map((claim) => claim.expiresAt), ...entry.markUntil.values()];
  if (times.length === 0) return;
  entry.timer = setTimeout(() => {
    entry.timer = null;
    prune(entry);
  }, Math.max(0, Math.min(...times) - Date.now()));
}

function prune(entry: Entry): void {
  const now = Date.now();
  const claims = entry.view.claims.filter((claim) => claim.expiresAt > now);
  const marks = { ...entry.view.marks };
  for (const [id, until] of entry.markUntil) {
    if (until > now) continue;
    entry.markUntil.delete(id);
    delete marks[id];
  }
  commit(entry, { claims, marks });
  reschedule(entry);
}

function applyChange(entry: Entry, elements: readonly WhiteboardElement[], removed: readonly string[], seq: number, board?: WhiteboardSummary, mark = true): void {
  const next = new Map(entry.server);
  const marks = { ...entry.view.marks };
  const page = entry.view.page;
  for (const el of elements) {
    if ((entry.at.get(el.id) ?? 0) > seq) continue;
    entry.at.set(el.id, seq);
    if (el.page !== page) {
      next.delete(el.id);
      continue;
    }
    next.set(el.id, el);
    if (mark && el.by.kind === "bot") {
      marks[el.id] = el.by.id;
      entry.markUntil.set(el.id, Date.now() + MARK_MS);
    }
  }
  for (const id of removed) {
    if ((entry.at.get(id) ?? 0) > seq) continue;
    entry.at.set(id, seq);
    next.delete(id);
    entry.own.delete(id);
    delete marks[id];
    entry.markUntil.delete(id);
  }
  entry.server = next;
  show(entry, { marks, ...(board ? { summary: board } : {}) });
  reschedule(entry);
}

function claimsOf(body: { claims?: WhiteboardClaim[] }): WhiteboardClaim[] {
  const now = Date.now();
  return (body.claims ?? []).filter((claim) => claim.expiresAt > now);
}

function drain(entry: Entry): void {
  const frames = entry.pending.splice(0);
  for (const frame of frames) if (frame.kind === "whiteboard.changed") onChanged(entry, frame);
}

async function load(entry: Entry, page?: string): Promise<void> {
  if (entry.syncing) return;
  entry.syncing = true;
  try {
    const query = page === undefined ? "" : `?page=${encodeURIComponent(page)}`;
    const body = await api<Whiteboard & { claims?: WhiteboardClaim[] }>(path(entry.boardId, query));
    entry.markUntil.clear();
    entry.at.clear();
    entry.server = new Map(body.elements.map((el) => [el.id, el] as const));
    show(entry, { status: "ready", summary: body, page: body.page, seq: body.seq, marks: {}, claims: claimsOf(body), note: null });
    reschedule(entry);
  } catch (error) {
    commit(entry, { status: error instanceof ApiError && error.status === 404 ? "gone" : "failed" });
  } finally {
    entry.syncing = false;
  }
  drain(entry);
}

async function fill(entry: Entry): Promise<void> {
  if (entry.syncing) return;
  entry.syncing = true;
  let resync = false;
  try {
    const changes = await api<WhiteboardChanges>(path(entry.boardId, `/changes?since=${entry.view.seq}`));
    if ("resync" in changes) resync = true;
    else {
      applyChange(entry, changes.elements, changes.removed, changes.seq, changes.board);
      commit(entry, { seq: Math.max(entry.view.seq, changes.seq) });
    }
  } catch (error) {
    if (error instanceof ApiError && error.body?.code === "whiteboard_resync") resync = true;
    else if (error instanceof ApiError && error.status === 404) commit(entry, { status: "gone" });
    else commit(entry, { note: "failed" });
  } finally {
    entry.syncing = false;
  }
  if (resync) await load(entry, entry.view.page);
  else drain(entry);
}

function onChanged(entry: Entry, frame: Extract<WhiteboardFrame, { kind: "whiteboard.changed" }>): void {
  if (entry.syncing) {
    entry.pending.push(frame);
    return;
  }
  const carried = frame.elements !== undefined || frame.removed !== undefined;
  if (frame.board && !carried) {
    commit(entry, { summary: frame.board, seq: Math.max(entry.view.seq, frame.boardSeq) });
    return;
  }
  if (frame.boardSeq <= entry.view.seq) return;
  if (carried && frame.boardSeq === entry.view.seq + 1) {
    applyChange(entry, frame.elements ?? [], frame.removed ?? [], frame.boardSeq, frame.board);
    commit(entry, { seq: frame.boardSeq });
    return;
  }
  void fill(entry);
}

export function applyWhiteboardFrame(frame: ServerFrame): void {
  if (frame.kind !== "whiteboard.changed" && frame.kind !== "whiteboard.claim" && frame.kind !== "whiteboard.deleted") return;
  const entry = entries.get(frame.boardId);
  if (!entry) return;
  if (frame.kind === "whiteboard.changed") onChanged(entry, frame);
  else if (frame.kind === "whiteboard.deleted") commit(entry, { status: "gone" });
  else {
    const others = entry.view.claims.filter((claim) => claim.botId !== frame.botId);
    commit(entry, { claims: frame.claim ? [...others, frame.claim] : others });
    reschedule(entry);
  }
}

function startLive(): void {
  stopLive = listenLiveFrames({
    onFrame: applyWhiteboardFrame,
    onMissedFrames: () => { for (const entry of entries.values()) if (entry.view.status === "ready") void fill(entry); },
  });
}

/** Holds a whiteboard open: the first holder loads it and listens for its frames, the last one lets go of both. No
 * request, timer or listener exists while nobody holds a whiteboard. */
export function acquireWhiteboard(boardId: string, page?: string): () => void {
  let entry = entries.get(boardId);
  if (!entry) {
    entry = { boardId, refs: 0, view: LOADING, server: new Map(), writes: [], own: new Map(), at: new Map(), syncing: false, pending: [], queue: Promise.resolve(), markUntil: new Map(), timer: null, lastTyping: new Map() };
    entries.set(boardId, entry);
    if (stopLive === null) startLive();
    void load(entry, page);
  }
  entry.refs += 1;
  const held = entry;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    held.refs -= 1;
    if (held.refs > 0) return;
    if (held.timer !== null) clearTimeout(held.timer);
    entries.delete(boardId);
    if (entries.size === 0) {
      stopLive?.();
      stopLive = null;
    }
    for (const listener of listeners) listener();
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useWhiteboard(boardId: string, page?: string): BoardView {
  const first = useRef(page);
  useEffect(() => acquireWhiteboard(boardId, first.current), [boardId]);
  return useSyncExternalStore(subscribe, () => entries.get(boardId)?.view ?? LOADING, () => LOADING);
}

export function whiteboardView(boardId: string): BoardView {
  return entries.get(boardId)?.view ?? LOADING;
}

export function retryWhiteboard(boardId: string): void {
  const entry = entries.get(boardId);
  if (entry) void load(entry, entry.view.page || undefined);
}

export function showWhiteboardPage(boardId: string, page: string): void {
  const entry = entries.get(boardId);
  if (entry && entry.view.page !== page) void load(entry, page);
}

export function dismissWhiteboardNote(boardId: string): void {
  const entry = entries.get(boardId);
  if (entry?.view.note) commit(entry, { note: null });
}

type Patch = Record<string, unknown>;

function patched(el: WhiteboardElement, set: Patch): WhiteboardElement {
  const next: Patch = { ...el };
  for (const [key, value] of Object.entries(set)) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  return next as unknown as WhiteboardElement;
}

function optimistic(base: ReadonlyMap<string, WhiteboardElement>, ops: readonly WhiteboardOp[], page: string, replace = false): Map<string, WhiteboardElement> {
  const next = new Map(base);
  for (const op of ops) {
    if (op.op === "add") {
      const input: WhiteboardElementInput = op.element;
      if (input.id === undefined || (!replace && next.has(input.id)) || (input.page ?? page) !== page) continue;
      next.set(input.id, { ...input, id: input.id, page, z: input.z ?? "", rev: 0, by: SELF, updatedAt: Date.now() } as WhiteboardElement);
    } else if (op.op === "update") {
      const known = next.get(op.id);
      if (known) next.set(op.id, patched(known, op.set as Patch));
    } else next.delete(op.id);
  }
  return next;
}

function guarded(entry: Entry, write: Pending): WhiteboardOp[] {
  return write.ops.map((op): WhiteboardOp => {
    if (op.op === "add" || op.ifRev !== undefined) return op;
    const base = write.seen.get(op.id);
    const now = entry.server.get(op.id)?.rev;
    const rev = now !== undefined && now !== base && entry.own.get(op.id) === now ? now : (base ?? entry.own.get(op.id));
    return rev !== undefined && rev > 0 ? { ...op, ifRev: rev } : op;
  });
}

function settle(entry: Entry, write: Pending): void {
  const at = entry.writes.indexOf(write);
  if (at >= 0) entry.writes.splice(at, 1);
}

function accept(entry: Entry, write: Pending, result: WhiteboardWriteResult): void {
  settle(entry, write);
  for (const [id, rev] of Object.entries(result.revs)) entry.own.set(id, rev);
  for (const id of result.removed) entry.own.delete(id);
  if (result.seq > entry.view.seq) {
    const shown = optimistic(entry.server, write.ops, entry.view.page, true);
    const server = new Map(entry.server);
    for (const [id, rev] of Object.entries(result.revs)) {
      const el = shown.get(id);
      if (el) server.set(id, { ...el, rev });
    }
    for (const id of result.removed) server.delete(id);
    for (const id of [...Object.keys(result.revs), ...result.removed]) entry.at.set(id, result.seq);
    entry.server = server;
  }
  show(entry, { note: null });
}

function reject(entry: Entry, write: Pending, error: unknown): void {
  settle(entry, write);
  const status = error instanceof ApiError ? error.status : undefined;
  if (status === 403) show(entry, { readOnly: true, note: "readOnly" });
  else show(entry, { note: status === 409 ? "refused" : "failed" });
  if (status === 409) void fill(entry);
}

async function send(entry: Entry, write: Pending): Promise<WriteOutcome> {
  try {
    const result = await api<WhiteboardWriteResult>(path(entry.boardId, "/write"), { method: "POST", body: JSON.stringify({ ops: guarded(entry, write) }) });
    accept(entry, write, result);
    return { ok: true, result };
  } catch (error) {
    reject(entry, write, error);
    return { ok: false };
  }
}

/** Shows the change at once and sends it as one write. Writes of one whiteboard go out one after the other. An element
 * added here needs its `id` and `z`. */
export function writeWhiteboard(boardId: string, ops: readonly WhiteboardOp[]): Promise<WriteOutcome> {
  const entry = entries.get(boardId);
  if (!entry || ops.length === 0) return Promise.resolve({ ok: false });
  const seen = new Map<string, number | undefined>();
  for (const op of ops) if (op.op !== "add" && op.ifRev === undefined) seen.set(op.id, entry.server.get(op.id)?.rev);
  const write: Pending = { ops, seen };
  entry.writes.push(write);
  show(entry, { note: null });
  const outcome = entry.queue.then(() => send(entry, write));
  entry.queue = outcome.catch(() => undefined);
  return outcome;
}

/** Tells the server that a person is typing in an element, at most once every 10 seconds. */
export function noteWhiteboardTyping(boardId: string, id: string): void {
  const entry = entries.get(boardId);
  if (!entry) return;
  const now = Date.now();
  if (now - (entry.lastTyping.get(id) ?? 0) < TYPING_GAP_MS) return;
  entry.lastTyping.set(id, now);
  void api(path(boardId, "/typing"), { method: "POST", body: JSON.stringify({ id }) }).catch(() => undefined);
}

export function resetWhiteboardsForTest(): void {
  for (const entry of entries.values()) if (entry.timer !== null) clearTimeout(entry.timer);
  entries.clear();
  listeners.clear();
  stopLive?.();
  stopLive = null;
}
