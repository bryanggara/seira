import { useMemo, useRef } from "react";

import type { WhiteboardElement, WhiteboardElementInput, WhiteboardOp } from "../../../shared/whiteboard";
import { WHITEBOARD_LIMITS } from "../../../shared/whiteboard";
import { noteWhiteboardTyping, whiteboardView, writeWhiteboard } from "@/state/whiteboards";
import { arrowsOn, newElementId, topKeys } from "./whiteboard-model";

type Patch = Record<string, unknown>;

/** What a person does to the whiteboard. Each call is one write, and one step for Undo. */
export interface WhiteboardEditor {
  add(inputs: readonly WhiteboardElementInput[]): string[];
  patch(items: ReadonlyArray<{ id: string; set: Patch }>): void;
  remove(ids: readonly string[]): void;
  undo(): void;
  typing(id: string): void;
}

interface Step {
  inverse: WhiteboardOp[];
  revs: Record<string, number>;
  before: Record<string, number>;
}

function strip(el: WhiteboardElement): WhiteboardElementInput {
  const { rev: _rev, by: _by, updatedAt: _updatedAt, ...rest } = el;
  return rest as WhiteboardElementInput;
}

function inverseOf(ops: readonly WhiteboardOp[], elements: ReadonlyMap<string, WhiteboardElement>): WhiteboardOp[] {
  const removals: Array<{ op: WhiteboardOp; arrow: boolean }> = [];
  const updates: WhiteboardOp[] = [];
  const restores: Array<{ op: WhiteboardOp; arrow: boolean }> = [];
  for (const op of ops) {
    if (op.op === "add") {
      if (op.element.id !== undefined) removals.push({ op: { op: "delete", id: op.element.id }, arrow: op.element.type === "arrow" });
      continue;
    }
    const prior = elements.get(op.id);
    if (!prior) continue;
    if (op.op === "delete") {
      restores.push({ op: { op: "add", element: strip(prior) }, arrow: prior.type === "arrow" });
      continue;
    }
    const before: Patch = {};
    for (const key of Object.keys(op.set)) before[key] = (prior as unknown as Patch)[key] ?? null;
    updates.push({ op: "update", id: op.id, set: before });
  }
  const arrowsFirst = removals.sort((a, b) => Number(b.arrow) - Number(a.arrow));
  const arrowsLast = restores.sort((a, b) => Number(a.arrow) - Number(b.arrow));
  return [...arrowsFirst.map((r) => r.op), ...updates, ...arrowsLast.map((r) => r.op)];
}

/** The person's own changes, newest last, at most 100 steps. A step skips every element that changed after it, so
 * Undo never takes back what a bot did. */
export function useWhiteboardEditor(boardId: string): WhiteboardEditor {
  const steps = useRef<Step[]>([]);
  const board = useRef(boardId);
  if (board.current !== boardId) {
    board.current = boardId;
    steps.current = [];
  }
  return useMemo<WhiteboardEditor>(() => {
    const run = (ops: WhiteboardOp[]): void => {
      if (ops.length === 0) return;
      const elements = whiteboardView(boardId).elements;
      const inverse = inverseOf(ops, elements);
      const before: Record<string, number> = {};
      for (const op of inverse) if (op.op !== "add" && elements.has(op.id)) before[op.id] = elements.get(op.id)!.rev;
      void writeWhiteboard(boardId, ops).then((outcome) => {
        if (!outcome.ok || !outcome.result || inverse.length === 0) return;
        steps.current = [...steps.current, { inverse, revs: outcome.result.revs, before }].slice(-WHITEBOARD_LIMITS.undoSteps);
      });
    };
    return {
      add(inputs) {
        const view = whiteboardView(boardId);
        const keys = topKeys(view.elements, inputs.length);
        const ids: string[] = [];
        const ops = inputs.map((input, i): WhiteboardOp => {
          const id = input.id ?? newElementId();
          ids.push(id);
          return { op: "add", element: { ...input, id, page: input.page ?? view.page, z: input.z ?? keys[i]! } };
        });
        run(ops);
        return ids;
      },
      patch(items) {
        run(items.filter((item) => Object.keys(item.set).length > 0).map((item): WhiteboardOp => ({ op: "update", id: item.id, set: item.set })));
      },
      remove(ids) {
        const elements = whiteboardView(boardId).elements;
        const wanted = new Set(ids.filter((id) => elements.has(id)));
        const attached = arrowsOn(elements, wanted).filter((id) => !wanted.has(id));
        run([...wanted, ...attached].map((id): WhiteboardOp => ({ op: "delete", id })));
      },
      undo() {
        const step = steps.current.at(-1);
        if (!step) return;
        steps.current = steps.current.slice(0, -1);
        const elements = whiteboardView(boardId).elements;
        const ops = step.inverse.filter((op) => {
          if (op.op === "add") return op.element.id !== undefined && !elements.has(op.element.id);
          const el = elements.get(op.id);
          return el !== undefined && el.rev === step.revs[op.id] && el.by.kind === "person";
        });
        if (ops.length === 0) return;
        void writeWhiteboard(boardId, ops).then((outcome) => {
          if (!outcome.ok || !outcome.result) return;
          const { revs } = outcome.result;
          steps.current = steps.current.map((older) => {
            const moved = { ...older.revs };
            for (const op of ops) if (op.op !== "add" && revs[op.id] !== undefined && moved[op.id] === step.before[op.id]) moved[op.id] = revs[op.id]!;
            return { ...older, revs: moved };
          });
        });
      },
      typing(id) {
        noteWhiteboardTyping(boardId, id);
      },
    };
  }, [boardId]);
}
