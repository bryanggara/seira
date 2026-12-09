import { chmodSync, closeSync, mkdirSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  WHITEBOARD_LIMITS,
  type WhiteboardAuthor,
  type WhiteboardBrand,
  type WhiteboardChanges,
  type WhiteboardElement,
  type WhiteboardPage,
  type WhiteboardSummary,
} from "../../shared/whiteboard.ts";
import type { PriorElement } from "./validate.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS boards (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  title TEXT NOT NULL,
  pages TEXT NOT NULL,
  brand TEXT,
  seq INTEGER NOT NULL,
  element_count INTEGER NOT NULL,
  next_e INTEGER NOT NULL,
  creator TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS boards_thread ON boards(thread_id, created_at);
CREATE TABLE IF NOT EXISTS elements (
  board_id TEXT NOT NULL,
  id TEXT NOT NULL,
  page TEXT NOT NULL,
  z TEXT NOT NULL,
  rev INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  attachment TEXT,
  json TEXT NOT NULL,
  PRIMARY KEY (board_id, id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS elements_page ON elements(board_id, page, z, id);
CREATE INDEX IF NOT EXISTS elements_seq ON elements(board_id, seq);
CREATE INDEX IF NOT EXISTS elements_attachment ON elements(attachment) WHERE attachment IS NOT NULL;
CREATE TABLE IF NOT EXISTS board_attachments (
  board_id TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (board_id, name)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS board_attachments_name ON board_attachments(name);
CREATE INDEX IF NOT EXISTS elements_attachment ON elements(attachment) WHERE attachment IS NOT NULL;
CREATE TABLE IF NOT EXISTS tombstones (
  board_id TEXT NOT NULL,
  id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  PRIMARY KEY (board_id, id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS tombstones_seq ON tombstones(board_id, seq);
CREATE TABLE IF NOT EXISTS writes (
  write_id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  author TEXT NOT NULL,
  before TEXT NOT NULL,
  revs TEXT NOT NULL,
  undone INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS writes_board ON writes(board_id, seq);
CREATE TABLE IF NOT EXISTS pending_pictures (
  name TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  PRIMARY KEY (name, thread_id)
) WITHOUT ROWID;
`;

export const WHITEBOARD_CACHED_BOARDS = 8;
const SWEEP_EVERY_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A board held in memory. Read it; only `commit` changes it. */
export interface BoardState {
  summary: WhiteboardSummary;
  nextE: number;
  elements: Map<string, WhiteboardElement>;
  pageCounts: Map<string, number>;
}

export interface StoredWrite {
  writeId: string;
  boardId: string;
  seq: number;
  author: WhiteboardAuthor;
  before: PriorElement[];
  revs: Record<string, number>;
  undone: boolean;
  createdAt: number;
}

export interface BoardCommit {
  upserts: WhiteboardElement[];
  removed: string[];
  title?: string;
  pages?: WhiteboardPage[];
  brand?: WhiteboardBrand | null;
  nextE?: number;
  /** Set by an undo: ids that come back after a removal. */
  reviving?: boolean;
  write?: { writeId: string; author: WhiteboardAuthor; before: PriorElement[]; revs: Record<string, number> };
  markUndone?: string;
  now: number;
}

export interface WhiteboardStoreOptions {
  now?: () => number;
  maxCached?: number;
  /** A signal that pictures wait for release after a later purge. It never runs while the store opens; read `pendingReleases()` to learn the names. */
  onPurged?: (attachments: string[]) => void;
}

export type WhiteboardStore = ReturnType<typeof openWhiteboardStore>;

const jsonOf = (row: unknown): string => (row as { json: string }).json;

function summaryOf(row: Record<string, unknown>): WhiteboardSummary {
  const brand = row.brand as string | null;
  return {
    id: row.id as string,
    threadId: row.thread_id as string,
    title: row.title as string,
    pages: JSON.parse(row.pages as string) as WhiteboardPage[],
    seq: row.seq as number,
    elementCount: row.element_count as number,
    createdBy: JSON.parse(row.creator as string) as WhiteboardAuthor,
    createdAt: row.created_at as number,
    updatedAt: row.updated_at as number,
    ...(brand ? { brand: JSON.parse(brand) as WhiteboardBrand } : {}),
    ...(row.deleted_at !== null ? { deletedAt: row.deleted_at as number } : {}),
  };
}

const attachmentOf = (el: WhiteboardElement): string | null => (el.type === "image" && el.attachment ? el.attachment : null);

export function openWhiteboardStore(dataDir: string, options: WhiteboardStoreOptions = {}) {
  const now = options.now ?? Date.now;
  const maxCached = options.maxCached ?? WHITEBOARD_CACHED_BOARDS;
  const file = dataDir === ":memory:" ? ":memory:" : join(dataDir, "whiteboards.db");
  if (file !== ":memory:") {
    mkdirSync(dirname(file), { recursive: true });
    closeSync(openSync(file, "a", 0o600));
    chmodSync(file, 0o600);
  }
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec(SCHEMA);

  const q = {
    board: db.prepare("SELECT * FROM boards WHERE id = ?"),
    byThread: db.prepare("SELECT * FROM boards WHERE thread_id = ? AND deleted_at IS NULL ORDER BY created_at, id"),
    insertBoard: db.prepare("INSERT INTO boards (id, thread_id, title, pages, brand, seq, element_count, next_e, creator, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, NULL, 0, 0, 1, ?, ?, ?, NULL)"),
    updateBoard: db.prepare("UPDATE boards SET title = ?, pages = ?, brand = ?, seq = ?, element_count = ?, next_e = ?, updated_at = ? WHERE id = ?"),
    markDeleted: db.prepare("UPDATE boards SET deleted_at = ?, updated_at = ? WHERE id = ?"),
    restore: db.prepare("UPDATE boards SET deleted_at = NULL, updated_at = ? WHERE id = ?"),
    expired: db.prepare("SELECT id FROM boards WHERE deleted_at IS NOT NULL AND deleted_at < ?"),
    allElements: db.prepare("SELECT json FROM elements WHERE board_id = ?"),
    pageElements: db.prepare("SELECT json FROM elements WHERE board_id = ? AND page = ? ORDER BY z, id"),
    putElement: db.prepare("INSERT INTO elements (board_id, id, page, z, rev, seq, attachment, json) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(board_id, id) DO UPDATE SET page = excluded.page, z = excluded.z, rev = excluded.rev, seq = excluded.seq, attachment = excluded.attachment, json = excluded.json"),
    deleteElement: db.prepare("DELETE FROM elements WHERE board_id = ? AND id = ?"),
    changedElements: db.prepare("SELECT json FROM elements WHERE board_id = ? AND seq > ?"),
    putTombstone: db.prepare("INSERT INTO tombstones (board_id, id, seq) VALUES (?, ?, ?) ON CONFLICT(board_id, id) DO UPDATE SET seq = excluded.seq"),
    dropTombstone: db.prepare("DELETE FROM tombstones WHERE board_id = ? AND id = ?"),
    removedSince: db.prepare("SELECT id FROM tombstones WHERE board_id = ? AND seq > ?"),
    pruneTombstones: db.prepare("DELETE FROM tombstones WHERE board_id = ? AND seq <= ?"),
    putWrite: db.prepare("INSERT INTO writes (write_id, board_id, seq, author, before, revs, undone, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)"),
    getWrite: db.prepare("SELECT * FROM writes WHERE write_id = ?"),
    markUndone: db.prepare("UPDATE writes SET undone = 1 WHERE write_id = ?"),
    pruneWrites: db.prepare("DELETE FROM writes WHERE board_id = ? AND seq <= ?"),
    purgeElements: db.prepare("DELETE FROM elements WHERE board_id = ?"),
    purgeTombstones: db.prepare("DELETE FROM tombstones WHERE board_id = ?"),
    purgeWrites: db.prepare("DELETE FROM writes WHERE board_id = ?"),
    purgeBoard: db.prepare("DELETE FROM boards WHERE id = ?"),
    noteAttachment: db.prepare("INSERT OR IGNORE INTO board_attachments (board_id, name) VALUES (?, ?)"),
    boardAttachments: db.prepare("SELECT name FROM board_attachments WHERE board_id = ?"),
    attachmentUsedElsewhere: db.prepare("SELECT 1 AS used FROM board_attachments WHERE name = ? AND board_id != ? LIMIT 1"),
    allAttachments: db.prepare("SELECT DISTINCT name FROM board_attachments"),
    attachmentUsed: db.prepare("SELECT 1 AS used FROM board_attachments WHERE name = ? UNION ALL SELECT 1 FROM elements WHERE attachment = ? LIMIT 1"),
    purgeAttachments: db.prepare("DELETE FROM board_attachments WHERE board_id = ?"),
    boardThread: db.prepare("SELECT thread_id FROM boards WHERE id = ?"),
    queueRelease: db.prepare("INSERT OR IGNORE INTO pending_pictures (name, thread_id) VALUES (?, ?)"),
    pendingReleases: db.prepare("SELECT DISTINCT name FROM pending_pictures ORDER BY name"),
    releaseDone: db.prepare("DELETE FROM pending_pictures WHERE name = ?"),
    pendingThreads: db.prepare("SELECT thread_id FROM pending_pictures WHERE name = ?"),
    boardsOfThread: db.prepare("SELECT id FROM boards WHERE thread_id = ?"),
    attachmentThreads: db.prepare("SELECT DISTINCT thread_id FROM boards WHERE id IN (SELECT board_id FROM board_attachments WHERE name = ? UNION SELECT board_id FROM elements WHERE attachment = ?)"),
  };

  const cache = new Map<string, BoardState>();
  const touch = (id: string, state: BoardState) => {
    cache.delete(id);
    cache.set(id, state);
    while (cache.size > maxCached) cache.delete(cache.keys().next().value as string);
  };

  const load = (id: string, includeDeleted: boolean): BoardState | null => {
    const hit = cache.get(id);
    if (hit) {
      if (hit.summary.deletedAt !== undefined && !includeDeleted) return null;
      touch(id, hit);
      return hit;
    }
    const row = q.board.get(id) as Record<string, unknown> | undefined;
    if (!row || (row.deleted_at !== null && !includeDeleted)) return null;
    const summary = summaryOf(row);
    const elements = new Map<string, WhiteboardElement>();
    const pageCounts = new Map<string, number>();
    for (const item of q.allElements.all(id)) {
      const el = JSON.parse(jsonOf(item)) as WhiteboardElement;
      elements.set(el.id, el);
      pageCounts.set(el.page, (pageCounts.get(el.page) ?? 0) + 1);
    }
    const state: BoardState = { summary, nextE: row.next_e as number, elements, pageCounts };
    touch(id, state);
    return state;
  };

  const transaction = <T>(run: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };

  const purge = (id: string): string[] => {
    const names = q.boardAttachments.all(id).map((row) => (row as { name: string }).name);
    const lost = names.filter((name) => q.attachmentUsedElsewhere.get(name, id) === undefined);
    const threadId = (q.boardThread.get(id) as { thread_id: string } | undefined)?.thread_id;
    transaction(() => {
      q.purgeElements.run(id);
      q.purgeTombstones.run(id);
      q.purgeWrites.run(id);
      q.purgeAttachments.run(id);
      q.purgeBoard.run(id);
      if (threadId !== undefined) for (const name of lost) q.queueRelease.run(name, threadId);
    });
    cache.delete(id);
    return lost;
  };

  const sweep = (at = now(), signal = true): number => {
    const ids = q.expired.all(at - WHITEBOARD_LIMITS.deletedKeepDays * DAY_MS).map((row) => (row as { id: string }).id);
    const lost = ids.flatMap(purge);
    if (signal && lost.length > 0) options.onPurged?.(lost);
    return ids.length;
  };
  sweep(now(), false);
  const timer = setInterval(() => sweep(), SWEEP_EVERY_MS);
  timer.unref();

  const summaryFor = (id: string, includeDeleted = false): WhiteboardSummary | null => {
    const hit = cache.get(id);
    if (hit && (includeDeleted || hit.summary.deletedAt === undefined)) return hit.summary;
    const row = q.board.get(id) as Record<string, unknown> | undefined;
    if (!row || (row.deleted_at !== null && !includeDeleted)) return null;
    return summaryOf(row);
  };

  const readWrite = (row: Record<string, unknown>): StoredWrite => ({
    writeId: row.write_id as string,
    boardId: row.board_id as string,
    seq: row.seq as number,
    author: JSON.parse(row.author as string) as WhiteboardAuthor,
    before: JSON.parse(row.before as string) as PriorElement[],
    revs: JSON.parse(row.revs as string) as Record<string, number>,
    undone: row.undone === 1,
    createdAt: row.created_at as number,
  });

  return {
    create(input: { id: string; threadId: string; title: string; pages: WhiteboardPage[]; creator: WhiteboardAuthor }): WhiteboardSummary {
      const at = now();
      q.insertBoard.run(input.id, input.threadId, input.title, JSON.stringify(input.pages), JSON.stringify(input.creator), at, at);
      return load(input.id, false)!.summary;
    },
    /** The board with its elements, from memory when it is one of the last few used. A deleted board comes back only with `includeDeleted`. */
    state(id: string, includeDeleted = false): BoardState | null {
      return load(id, includeDeleted);
    },
    summary: summaryFor,
    listByThread(threadId: string): WhiteboardSummary[] {
      return q.byThread.all(threadId).map((row) => cache.get((row as { id: string }).id)?.summary ?? summaryOf(row as Record<string, unknown>));
    },
    /** The elements of one page, lowest `z` first. A board that is not in memory is read page by page. */
    pageElements(id: string, page: string): WhiteboardElement[] {
      const hit = cache.get(id);
      if (hit) {
        touch(id, hit);
        return [...hit.elements.values()].filter((el) => el.page === page).sort((a, b) => (a.z < b.z ? -1 : a.z > b.z ? 1 : a.id < b.id ? -1 : 1));
      }
      return q.pageElements.all(id, page).map((row) => JSON.parse(jsonOf(row)) as WhiteboardElement);
    },
    elementsByIds(id: string, ids: readonly string[]): WhiteboardElement[] {
      const state = load(id, true);
      return state ? ids.flatMap((one) => state.elements.get(one) ?? []) : [];
    },
    /** Everything after `since`, or `resync` when `since` is older than the changes the board keeps. */
    changes(id: string, since: number): WhiteboardChanges | null {
      const summary = summaryFor(id);
      if (!summary) return null;
      if (since > summary.seq || summary.seq - since > WHITEBOARD_LIMITS.keptChanges) return { seq: summary.seq, resync: true };
      if (since === summary.seq) return { seq: summary.seq, elements: [], removed: [], board: summary };
      return {
        seq: summary.seq,
        elements: q.changedElements.all(id, since).map((row) => JSON.parse(jsonOf(row)) as WhiteboardElement),
        removed: q.removedSince.all(id, since).map((row) => (row as { id: string }).id),
        board: summary,
      };
    },
    /** One transaction: the elements, the changed board fields, the write record. Returns the new `seq`. Memory changes only after the commit. */
    commit(id: string, change: BoardCommit): { seq: number; summary: WhiteboardSummary } {
      const state = load(id, true);
      if (!state) throw new Error("no such whiteboard");
      const seq = state.summary.seq + 1;
      const removed = change.removed.filter((one) => state.elements.has(one));
      const counts = new Map(state.pageCounts);
      let count = state.summary.elementCount;
      for (const el of change.upserts) {
        const old = state.elements.get(el.id);
        if (!old) count += 1;
        else counts.set(old.page, (counts.get(old.page) ?? 1) - 1);
        counts.set(el.page, (counts.get(el.page) ?? 0) + 1);
      }
      for (const one of removed) {
        const old = state.elements.get(one)!;
        counts.set(old.page, (counts.get(old.page) ?? 1) - 1);
        count -= 1;
      }
      const title = change.title ?? state.summary.title;
      const pages = change.pages ?? state.summary.pages;
      const brand = change.brand === undefined ? state.summary.brand : change.brand ?? undefined;
      const nextE = change.nextE ?? state.nextE;
      transaction(() => {
        for (const el of change.upserts) {
          const picture = attachmentOf(el);
          q.putElement.run(id, el.id, el.page, el.z, el.rev, seq, picture, JSON.stringify(el));
          if (picture) q.noteAttachment.run(id, picture);
          if (change.reviving) q.dropTombstone.run(id, el.id);
        }
        for (const one of removed) {
          q.deleteElement.run(id, one);
          q.putTombstone.run(id, one, seq);
        }
        q.updateBoard.run(title, JSON.stringify(pages), brand ? JSON.stringify(brand) : null, seq, count, nextE, change.now, id);
        if (change.write) q.putWrite.run(change.write.writeId, id, seq, JSON.stringify(change.write.author), JSON.stringify(change.write.before), JSON.stringify(change.write.revs), change.now);
        if (change.markUndone) q.markUndone.run(change.markUndone);
        const floor = seq - WHITEBOARD_LIMITS.keptChanges;
        if (floor > 0) {
          q.pruneTombstones.run(id, floor);
          q.pruneWrites.run(id, floor);
        }
      });
      for (const el of change.upserts) state.elements.set(el.id, el);
      for (const one of removed) state.elements.delete(one);
      state.pageCounts = new Map([...counts].filter(([, value]) => value > 0));
      state.nextE = nextE;
      state.summary = { ...state.summary, title, pages, seq, elementCount: count, updatedAt: change.now, ...(brand ? { brand } : {}) };
      if (!brand) delete state.summary.brand;
      touch(id, state);
      return { seq, summary: state.summary };
    },
    markUndone(writeId: string): void {
      q.markUndone.run(writeId);
    },
    write(writeId: string): StoredWrite | null {
      const row = q.getWrite.get(writeId) as Record<string, unknown> | undefined;
      return row ? readWrite(row) : null;
    },
    /** Hides the board at once and keeps it for `deletedKeepDays`. */
    remove(id: string): boolean {
      const state = load(id, false);
      if (!state) return false;
      const at = now();
      q.markDeleted.run(at, at, id);
      state.summary = { ...state.summary, deletedAt: at, updatedAt: at };
      cache.delete(id);
      sweep(at);
      return true;
    },
    restore(id: string): WhiteboardSummary | null {
      const row = q.board.get(id) as Record<string, unknown> | undefined;
      if (!row || row.deleted_at === null) return null;
      q.restore.run(now(), id);
      cache.delete(id);
      return load(id, false)!.summary;
    },
    sweep,
    /** Marks a picture as uploaded for this board, so a later write may use it. */
    allowAttachment(boardId: string, name: string): void {
      q.noteAttachment.run(boardId, name);
    },
    hasAttachment(boardId: string, name: string): boolean {
      return (q.boardAttachments.all(boardId) as { name: string }[]).some((row) => row.name === name);
    },
    /** The names of every picture that a whiteboard brought in, including deleted boards that can still come back. */
    attachments(): string[] {
      return q.allAttachments.all().map((row) => (row as { name: string }).name);
    },
    /** Whether any board, a deleted one that can still come back included, shows the picture. */
    usesAttachment(name: string): boolean {
      return q.attachmentUsed.get(name, name) !== undefined;
    },
    /** The conversations of every board, a deleted one included, that holds the picture, and of every purged board whose picture still waits for release. */
    threadsUsingAttachment(name: string): string[] {
      // A pending picture keeps the readers of its former conversation until its file is gone.
      const threads = q.attachmentThreads.all(name, name).concat(q.pendingThreads.all(name));
      return [...new Set(threads.map((row) => (row as { thread_id: string }).thread_id))];
    },
    /** Removes every board of a conversation for good, deleted ones too. Returns the pictures that no remaining board holds. */
    purgeThread(threadId: string): string[] {
      const ids = q.boardsOfThread.all(threadId).map((row) => (row as { id: string }).id);
      return [...new Set(ids.flatMap(purge))];
    },
    /** The pictures that a purge left without a board and that the server has not released yet. They survive a restart. */
    pendingReleases(): string[] {
      return q.pendingReleases.all().map((row) => (row as { name: string }).name);
    },
    releaseDone(name: string): void {
      q.releaseDone.run(name);
    },
    cached(): string[] {
      return [...cache.keys()];
    },
    close(): void {
      clearInterval(timer);
      db.close();
    },
  };
}
