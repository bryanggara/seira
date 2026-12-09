import { randomUUID } from "node:crypto";

import { boxesOverlap, elementBounds } from "../../shared/whiteboard-geometry.ts";
import { boardIssues } from "../../shared/whiteboard-issues.ts";
import {
  WHITEBOARD_ID_PATTERN,
  WHITEBOARD_LIMITS,
  type Whiteboard,
  type WhiteboardAuthor,
  type WhiteboardBox,
  type WhiteboardBrand,
  type WhiteboardChanges,
  type WhiteboardClaim,
  type WhiteboardElement,
  type WhiteboardFrame,
  type WhiteboardIssue,
  type WhiteboardPage,
  type WhiteboardProblemCode,
  type WhiteboardRefusedOp,
  type WhiteboardSummary,
  type WhiteboardWriteResult,
} from "../../shared/whiteboard.ts";
import { openWhiteboardStore, type BoardState, type WhiteboardStore } from "../whiteboards/store.ts";
import { applyWrite } from "../whiteboards/validate.ts";

const L = WHITEBOARD_LIMITS;
const DEFAULT_TITLE = "Whiteboard";
const MAX_CLAIM_IDS = L.readIds;
const CLAIM_FRAME_EVERY_MS = L.claimTtlMs / 4;
const MAX_TIMER_MS = 2 ** 31 - 1;

export interface WhiteboardHostDeps {
  dataDir: string;
  emit(frame: WhiteboardFrame): void;
  now?: () => number;
  newId?: () => string;
  /** Called with the names of the pictures that no whiteboard holds any more. */
  onPurged?: (attachments: string[]) => void;
  /** Called when the host closes. */
  onClose?: () => void;
}

export type WhiteboardProblem = { ok: false; code: WhiteboardProblemCode; message: string };
export type WriteOutcome = { ok: true; result: WhiteboardWriteResult } | { ok: false; code: WhiteboardProblemCode; message: string; refused: WhiteboardRefusedOp[] };
export type UndoOutcome = { ok: true; restored: number; skipped: number; seq: number } | (WhiteboardProblem & { undone?: true });
export type ClaimInput = { page?: string; area?: WhiteboardBox; ids?: readonly string[] };

export interface WhiteboardHost {
  readonly store: WhiteboardStore;
  create(input: { threadId: string; title?: string; creator: WhiteboardAuthor }): WhiteboardSummary;
  summary(id: string): WhiteboardSummary | null;
  list(threadId: string): WhiteboardSummary[];
  /** The board with the elements of `page` (the first page when absent); null when the board or the page is missing. */
  board(id: string, page?: string): Whiteboard | null;
  changes(id: string, since: number): WhiteboardChanges | null;
  write(id: string, write: unknown, actor: WhiteboardAuthor, check?: { attachmentOk?: (name: string) => boolean }): WriteOutcome;
  rename(id: string, title: string): WhiteboardSummary | WhiteboardProblem;
  setBrand(id: string, brand: WhiteboardBrand | null): WhiteboardSummary | WhiteboardProblem;
  setPages(id: string, pages: readonly { id?: string; name: string }[]): WhiteboardSummary | WhiteboardProblem;
  remove(id: string): boolean;
  restore(id: string): WhiteboardSummary | null;
  undo(writeId: string, actor: WhiteboardAuthor): UndoOutcome;
  claim(boardId: string, botId: string, claim: ClaimInput): WhiteboardClaim | WhiteboardProblem;
  clearClaim(boardId: string, botId: string): boolean;
  claims(boardId: string): WhiteboardClaim[];
  /** A person types in an element: for `textBusyMs` a bot may not change it. */
  typing(boardId: string, elementId: string): boolean;
  busy(boardId: string, elementId: string): boolean;
  /** Whether any board shows the picture, a deleted board that can still come back included. */
  usesAttachment(name: string): boolean;
  /** The conversations of the boards that hold the picture, deleted boards included. */
  threadsUsingAttachment(name: string): string[];
  /** Removes every board of a deleted conversation, with its pictures that no other board holds. */
  dropThread(threadId: string): void;
  close(): void;
}

const problem = (code: WhiteboardProblemCode, message: string): WhiteboardProblem => ({ ok: false, code, message });
const ISSUE_MARGIN = 60;
const CELL = 200;
const NOT_FOUND = "This whiteboard does not exist.";

export function createWhiteboardHost(deps: WhiteboardHostDeps): WhiteboardHost {
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? (() => randomUUID());
  const store = openWhiteboardStore(deps.dataDir, { now, ...(deps.onPurged ? { onPurged: deps.onPurged } : {}) });
  const claims = new Map<string, Map<string, WhiteboardClaim>>();
  const claimFrames = new Map<string, number>();
  const typingMarks = new Map<string, number>();
  let claimTimer: ReturnType<typeof setTimeout> | null = null;

  const frameChanged = (summary: WhiteboardSummary, extra: { elements?: WhiteboardElement[]; removed?: string[] } = {}) =>
    deps.emit({ kind: "whiteboard.changed", boardId: summary.id, threadId: summary.threadId, boardSeq: summary.seq, ...extra });
  const metaFrame = (summary: WhiteboardSummary) =>
    deps.emit({ kind: "whiteboard.changed", boardId: summary.id, threadId: summary.threadId, boardSeq: summary.seq, board: summary });

  const emitClaim = (boardId: string, botId: string, claim: WhiteboardClaim | null) => {
    const summary = store.summary(boardId, true);
    if (summary) deps.emit({ kind: "whiteboard.claim", boardId, threadId: summary.threadId, botId, claim });
  };

  const armClaimTimer = () => {
    if (claimTimer) clearTimeout(claimTimer);
    claimTimer = null;
    let soonest = Infinity;
    for (const held of claims.values()) for (const claim of held.values()) soonest = Math.min(soonest, claim.expiresAt);
    if (soonest === Infinity) return;
    claimTimer = setTimeout(expireClaims, Math.min(Math.max(0, soonest - now()), MAX_TIMER_MS));
    claimTimer.unref();
  };
  const dropClaim = (boardId: string, botId: string): boolean => {
    const held = claims.get(boardId);
    if (!held?.delete(botId)) return false;
    if (held.size === 0) claims.delete(boardId);
    claimFrames.delete(`${boardId}\u0000${botId}`);
    return true;
  };
  function expireClaims() {
    claimTimer = null;
    const at = now();
    for (const [boardId, held] of claims) {
      for (const [botId, claim] of held) {
        if (claim.expiresAt > at) continue;
        dropClaim(boardId, botId);
        emitClaim(boardId, botId, null);
      }
    }
    armClaimTimer();
  }

  const forgetBoard = (id: string) => {
    claims.delete(id);
    const prefix = `${id}\u0000`;
    for (const key of claimFrames.keys()) if (key.startsWith(prefix)) claimFrames.delete(key);
    for (const key of typingMarks.keys()) if (key.startsWith(prefix)) typingMarks.delete(key);
  };

  const around = (pageEls: WhiteboardElement[], touched: ReadonlySet<string>): WhiteboardElement[] => {
    const byId = new Map(pageEls.map((el) => [el.id, el]));
    const boxes = new Map(pageEls.map((el) => [el.id, elementBounds(el, byId)]));
    const cells = new Map<string, string[]>();
    const large: string[] = [];
    const span = (box: WhiteboardBox) => [Math.floor(box.x / CELL), Math.floor((box.x + box.w) / CELL), Math.floor(box.y / CELL), Math.floor((box.y + box.h) / CELL)] as const;
    for (const [id, box] of boxes) {
      const [x0, x1, y0, y1] = span(box);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > 16) {
        large.push(id);
        continue;
      }
      for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) (cells.get(`${cx},${cy}`) ?? cells.set(`${cx},${cy}`, []).get(`${cx},${cy}`)!).push(id);
    }
    const keep = new Set<string>();
    for (const id of touched) {
      const box = boxes.get(id);
      if (!box) continue;
      keep.add(id);
      const zone = { x: box.x - ISSUE_MARGIN, y: box.y - ISSUE_MARGIN, w: box.w + 2 * ISSUE_MARGIN, h: box.h + 2 * ISSUE_MARGIN };
      const [x0, x1, y0, y1] = span(zone);
      const candidates = (x1 - x0 + 1) * (y1 - y0 + 1) > 400 ? [...boxes.keys()] : [];
      if (candidates.length === 0) for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) candidates.push(...(cells.get(`${cx},${cy}`) ?? []));
      for (const other of [...candidates, ...large]) if (!keep.has(other) && boxesOverlap(zone, boxes.get(other)!)) keep.add(other);
    }
    for (const id of keep) {
      const el = byId.get(id)!;
      if (el.type !== "arrow") continue;
      for (const end of [el.from, el.to]) if ("id" in end && byId.has(end.id)) keep.add(end.id);
    }
    return pageEls.filter((el) => keep.has(el.id));
  };

  const issuesFor = (state: BoardState, touched: ReadonlySet<string>): { issues: WhiteboardIssue[]; more: number } => {
    const pages = new Set<string>();
    for (const id of touched) {
      const el = state.elements.get(id);
      if (el) pages.add(el.page);
    }
    let all: WhiteboardIssue[] = [];
    let more = 0;
    for (const page of pages) {
      const found = boardIssues(around(store.pageElements(state.summary.id, page), touched), { limit: 5, focus: new Set(touched) });
      const mine = found.issues.filter((issue) => issue.ids.some((one) => touched.has(one)));
      all = all.concat(mine);
      if (mine.length === found.issues.length) more += found.more;
    }
    all.sort((a, b) => b.severity - a.severity);
    return { issues: all.slice(0, 5), more: more + Math.max(0, all.length - 5) };
  };

  const frameCarries = (elements: WhiteboardElement[], removed: string[]): boolean =>
    elements.length + removed.length <= L.frameElements && Buffer.byteLength(JSON.stringify({ elements, removed })) <= L.frameBytes;

  const live = (id: string): BoardState | null => store.state(id);

  const metaChange = (id: string, change: { title?: string; pages?: WhiteboardPage[]; brand?: WhiteboardBrand | null }): WhiteboardSummary | WhiteboardProblem => {
    if (!live(id)) return problem("whiteboard_not_found", NOT_FOUND);
    const { summary } = store.commit(id, { upserts: [], removed: [], ...change, now: now() });
    metaFrame(summary);
    return summary;
  };

  const host: WhiteboardHost = {
    store,
    create({ threadId, title, creator }) {
      const at = now();
      const summary = store.create({ id: newId(), threadId, title: (title?.trim() || DEFAULT_TITLE).slice(0, L.title), pages: [{ id: "p1", name: "Page 1", at }], creator });
      metaFrame(summary);
      return summary;
    },
    summary: (id) => store.summary(id),
    list: (threadId) => store.listByThread(threadId),
    board(id, page) {
      const summary = store.summary(id);
      if (!summary) return null;
      const target = page ?? summary.pages[0]?.id;
      if (target === undefined || !summary.pages.some((one) => one.id === target)) return null;
      return { ...summary, page: target, elements: store.pageElements(id, target) };
    },
    changes: (id, since) => store.changes(id, since),

    write(id, raw, actor, check) {
      const state = live(id);
      if (!state) return { ok: false, code: "whiteboard_not_found", message: NOT_FOUND, refused: [] };
      const at = now();
      const checked = applyWrite(raw, {
        elements: state.elements, pages: state.summary.pages, pageCounts: state.pageCounts, total: state.summary.elementCount, nextE: state.nextE,
      }, { actor, now: at, busy: (elementId) => host.busy(id, elementId), ...(check?.attachmentOk ? { attachmentOk: check.attachmentOk } : {}) });
      if (!checked.ok) return { ok: false, code: checked.refused[0]!.code, message: checked.refused[0]!.message, refused: checked.refused };
      const applied = checked.applied;
      const writeId = newId();
      const revs = { ...applied.revs, ...Object.fromEntries(applied.removed.map((one) => [one, 0])) };
      const { seq } = store.commit(id, {
        upserts: applied.upserts, removed: applied.removed, nextE: applied.nextE, now: at,
        write: { writeId, author: actor, before: applied.before, revs },
      });
      const summary = state.summary;
      if (frameCarries(applied.upserts, applied.removed)) frameChanged(summary, { elements: applied.upserts, removed: applied.removed });
      else frameChanged(summary);
      if (actor.kind === "bot") {
        const claim = claims.get(id)?.get(actor.id);
        if (claim) {
          claim.expiresAt = at + L.claimTtlMs;
          const key = `${id}\u0000${actor.id}`;
          if (at - (claimFrames.get(key) ?? 0) >= CLAIM_FRAME_EVERY_MS) {
            claimFrames.set(key, at);
            emitClaim(id, actor.id, { ...claim });
          }
          armClaimTimer();
        }
      }
      const found = issuesFor(state, new Set([...applied.added, ...applied.changed]));
      return {
        ok: true,
        result: { writeId, seq, revs: applied.revs, added: applied.added, changed: applied.changed, removed: applied.removed, issues: found.issues, moreIssues: found.more },
      };
    },

    rename(id, title) {
      const clean = title.trim();
      if (!clean || clean.length > L.title) return problem("whiteboard_text_too_long", `Use a title of 1 to ${L.title} characters.`);
      return metaChange(id, { title: clean });
    },
    setBrand(id, brand) {
      return metaChange(id, { brand });
    },
    setPages(id, wanted) {
      const state = live(id);
      if (!state) return problem("whiteboard_not_found", NOT_FOUND);
      if (wanted.length < 1 || wanted.length > L.pages) return problem("whiteboard_limit", `A whiteboard has 1 to ${L.pages} pages.`);
      const known = new Map(state.summary.pages.map((page) => [page.id, page]));
      const used = new Set<string>();
      let counter = state.summary.pages.length + 1;
      const next: WhiteboardPage[] = [];
      for (const item of wanted) {
        const name = item.name.trim();
        if (!name || name.length > L.pageName) return problem("whiteboard_text_too_long", `Use a page name of 1 to ${L.pageName} characters.`);
        let pageId = item.id;
        if (pageId === undefined) {
          do {
            pageId = `p${counter}`;
            counter += 1;
          } while (known.has(pageId) || used.has(pageId));
        }
        if (!WHITEBOARD_ID_PATTERN.test(pageId) || used.has(pageId)) return problem("whiteboard_shape", "A page id is not valid or used twice.");
        used.add(pageId);
        next.push({ id: pageId, name, at: known.get(pageId)?.at ?? now() });
      }
      for (const [pageId, count] of state.pageCounts) {
        if (!used.has(pageId) && count > 0) return problem("whiteboard_shape", "Move or delete the elements on a page before you remove it.");
      }
      return metaChange(id, { pages: next });
    },
    remove(id) {
      const summary = store.summary(id);
      if (!summary || !store.remove(id)) return false;
      forgetBoard(id);
      armClaimTimer();
      deps.emit({ kind: "whiteboard.deleted", boardId: id, threadId: summary.threadId });
      return true;
    },
    restore(id) {
      const summary = store.restore(id);
      if (summary) metaFrame(summary);
      return summary;
    },

    undo(writeId, actor) {
      const stored = store.write(writeId);
      if (!stored) return problem("whiteboard_not_found", "This change is too old to undo.");
      if (stored.undone) return { ok: false, code: "whiteboard_changed", message: "This change was already undone.", undone: true };
      const state = live(stored.boardId);
      if (!state) return problem("whiteboard_not_found", NOT_FOUND);
      const at = now();
      const restores: WhiteboardElement[] = [];
      const deletes: string[] = [];
      let skipped = 0;
      const pageRoom = new Map(state.pageCounts);
      let total = state.summary.elementCount;
      const hasPage = (page: string) => state.summary.pages.some((one) => one.id === page);
      const room = (page: string) => total < L.elementsPerBoard && (pageRoom.get(page) ?? 0) < L.elementsPerPage;
      for (const { id, prior } of stored.before) {
        const rev = stored.revs[id];
        const now_ = state.elements.get(id);
        if (prior === null) {
          if (now_ && now_.rev === rev) deletes.push(id);
          else skipped += 1;
          continue;
        }
        if (rev === 0) {
          if (!now_ && hasPage(prior.page) && room(prior.page)) {
            restores.push({ ...prior, rev: prior.rev + 1, by: actor, updatedAt: at });
            pageRoom.set(prior.page, (pageRoom.get(prior.page) ?? 0) + 1);
            total += 1;
          } else skipped += 1;
          continue;
        }
        if (now_ && now_.rev === rev && hasPage(prior.page) && (prior.page === now_.page || room(prior.page))) {
          restores.push({ ...prior, rev: now_.rev + 1, by: actor, updatedAt: at });
        } else skipped += 1;
      }
      const restoredIds = new Set(restores.map((el) => el.id));
      const gone = new Set(deletes);
      const refers = (arrow: WhiteboardElement, ids: ReadonlySet<string>) =>
        arrow.type === "arrow" && [arrow.from, arrow.to].some((end) => "id" in end && ids.has(end.id));
      const survives = (id: string) => (gone.has(id) ? false : restoredIds.has(id) || state.elements.has(id));
      const view = [...state.elements.values()].filter((el) => !restoredIds.has(el.id) && !gone.has(el.id)).concat(restores);
      for (const id of gone) {
        if (view.some((el) => refers(el, new Set([id])))) {
          gone.delete(id);
          skipped += 1;
        }
      }
      const finals = restores.filter((el) => {
        const sound = el.type !== "arrow" || [el.from, el.to].every((end) => !("id" in end) || (survives(end.id) && (restores.find((one) => one.id === end.id) ?? state.elements.get(end.id))?.page === el.page));
        if (!sound) skipped += 1;
        return sound;
      });
      const removedIds = [...gone];
      if (finals.length === 0 && removedIds.length === 0) {
        store.markUndone(writeId);
        return { ok: true, restored: 0, skipped, seq: state.summary.seq };
      }
      const { seq } = store.commit(stored.boardId, { upserts: finals, removed: removedIds, reviving: true, markUndone: writeId, now: at });
      if (frameCarries(finals, removedIds)) frameChanged(state.summary, { elements: finals, removed: removedIds });
      else frameChanged(state.summary);
      return { ok: true, restored: finals.length + removedIds.length, skipped, seq };
    },

    claim(boardId, botId, input) {
      const state = live(boardId);
      if (!state) return problem("whiteboard_not_found", NOT_FOUND);
      const page = input.page ?? state.summary.pages[0]?.id;
      if (page === undefined || !state.summary.pages.some((one) => one.id === page)) return problem("whiteboard_page_missing", "This page does not exist.");
      const ids = input.ids ? [...new Set(input.ids)] : undefined;
      if (ids && (ids.length > MAX_CLAIM_IDS || ids.some((one) => !WHITEBOARD_ID_PATTERN.test(one)))) return problem("whiteboard_limit", `Claim at most ${MAX_CLAIM_IDS} elements.`);
      const area = input.area;
      if (area && !([area.x, area.y, area.w, area.h].every((value) => Number.isFinite(value)) && Math.abs(area.x) <= L.coordinate && Math.abs(area.y) <= L.coordinate && area.w > 0 && area.h > 0 && area.w <= L.size && area.h <= L.size)) {
        return problem("whiteboard_shape", "The claimed area is not valid.");
      }
      const claim: WhiteboardClaim = { botId, page, ...(area ? { area: { x: area.x, y: area.y, w: area.w, h: area.h } } : {}), ...(ids?.length ? { ids } : {}), expiresAt: now() + L.claimTtlMs };
      const held = claims.get(boardId) ?? new Map<string, WhiteboardClaim>();
      held.set(botId, claim);
      claims.set(boardId, held);
      claimFrames.set(`${boardId}\u0000${botId}`, now());
      emitClaim(boardId, botId, claim);
      armClaimTimer();
      return claim;
    },
    clearClaim(boardId, botId) {
      if (!dropClaim(boardId, botId)) return false;
      emitClaim(boardId, botId, null);
      armClaimTimer();
      return true;
    },
    claims(boardId) {
      const at = now();
      return [...(claims.get(boardId)?.values() ?? [])].filter((claim) => claim.expiresAt > at).map((claim) => ({ ...claim }));
    },

    typing(boardId, elementId) {
      const state = live(boardId);
      if (!state?.elements.has(elementId)) return false;
      const at = now();
      if (typingMarks.size > 200) for (const [key, until] of typingMarks) if (until <= at) typingMarks.delete(key);
      typingMarks.set(`${boardId}\u0000${elementId}`, at + L.textBusyMs);
      return true;
    },
    busy(boardId, elementId) {
      const key = `${boardId}\u0000${elementId}`;
      const until = typingMarks.get(key);
      if (until === undefined) return false;
      if (until > now()) return true;
      typingMarks.delete(key);
      return false;
    },
    usesAttachment: (name) => store.usesAttachment(name),
    threadsUsingAttachment: (name) => store.threadsUsingAttachment(name),
    dropThread(threadId) {
      const shown = store.listByThread(threadId);
      const lost = store.purgeThread(threadId);
      for (const board of shown) forgetBoard(board.id);
      armClaimTimer();
      for (const board of shown) deps.emit({ kind: "whiteboard.deleted", boardId: board.id, threadId });
      if (lost.length > 0) deps.onPurged?.(lost);
    },
    close() {
      if (claimTimer) clearTimeout(claimTimer);
      claimTimer = null;
      deps.onClose?.();
      store.close();
    },
  };
  return host;
}
