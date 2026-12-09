// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WhiteboardEditor } from "./use-whiteboard-undo";

const board = vi.hoisted(() => ({ elements: new Map<string, Record<string, unknown>>(), writes: [] as unknown[][] }));
vi.mock("@/state/whiteboards", () => ({
  whiteboardView: () => ({ elements: board.elements, page: "p1" }),
  noteWhiteboardTyping: () => {},
  writeWhiteboard: async (_boardId: string, ops: Array<Record<string, unknown> & { op: string; id?: string; element?: { id: string }; set?: Record<string, unknown> }>) => {
    board.writes.push(ops);
    const revs: Record<string, number> = {};
    for (const op of ops) {
      const id = op.op === "add" ? op.element!.id : op.id!;
      const known = board.elements.get(id);
      if (op.op === "delete") board.elements.delete(id);
      else if (op.op === "add") board.elements.set(id, { ...op.element, rev: 1, by: { kind: "person", id: "ana" } });
      else if (known) board.elements.set(id, { ...known, ...op.set, rev: (known.rev as number) + 1, by: { kind: "person", id: "ana" } });
      revs[id] = (board.elements.get(id)?.rev as number | undefined) ?? 0;
    }
    return { ok: true, result: { revs } };
  },
}));

const { useWhiteboardEditor } = await import("./use-whiteboard-undo");
const { WHITEBOARD_LIMITS } = await import("../../../shared/whiteboard");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let editor: WhiteboardEditor;
let host: HTMLDivElement;
let root: Root;
function Probe() { editor = useWhiteboardEditor("wb1"); return null; }
const settle = () => act(async () => { for (let i = 0; i < 3; i += 1) await Promise.resolve(); });
const put = (id: string, x = 0, by: "person" | "bot" = "person") => { board.elements.set(id, { id, type: "sticky", x, y: 0, rev: 1, by: { kind: by, id: by === "bot" ? "rai" : "ana" } }); };
const move = async (id: string, x: number) => { await act(async () => { editor.patch([{ id, set: { x } }]); }); await settle(); };
const undo = async () => { await act(async () => { editor.undo(); }); await settle(); };
const xs = (...ids: string[]) => ids.map((id) => board.elements.get(id)?.x);

beforeEach(() => {
  board.elements = new Map();
  board.writes = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(createElement(Probe)));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("Undo steps of the person (AC-33)", () => {
  it("keeps the last 100 steps and drops the oldest when a 101st change comes", async () => {
    expect(WHITEBOARD_LIMITS.undoSteps).toBe(100);
    for (let i = 0; i < 101; i += 1) put(`e${i}`);
    for (let i = 0; i < 101; i += 1) await move(`e${i}`, 50);
    board.writes = [];
    for (let i = 0; i < 105; i += 1) await undo();
    expect(board.writes).toHaveLength(100);
    expect(board.elements.get("e0")!.x).toBe(50);
    expect(board.elements.get("e1")!.x).toBe(0);
    expect(board.elements.get("e100")!.x).toBe(0);
  });

  it("undoes the last own change first and goes back one change at a time", async () => {
    put("a");
    await move("a", 10);
    await move("a", 20);
    await undo();
    expect(xs("a")).toEqual([10]);
    await undo();
    expect(xs("a")).toEqual([0]);
  });

  it("leaves a bot's change alone and does not count it as a step", async () => {
    put("a");
    put("b");
    put("c");
    await move("a", 10);
    board.elements.set("b", { ...board.elements.get("b")!, x: 99, rev: 2, by: { kind: "bot", id: "rai" } });
    await move("c", 30);
    await undo();
    await undo();
    expect(xs("a", "b", "c")).toEqual([0, 99, 0]);
    board.writes = [];
    await undo();
    expect(board.writes).toEqual([]);
    expect(xs("b")).toEqual([99]);
  });

  it("skips the own change of an element that a bot changed after it", async () => {
    put("a");
    await move("a", 10);
    board.elements.set("a", { ...board.elements.get("a")!, x: 77, rev: 5, by: { kind: "bot", id: "rai" } });
    board.writes = [];
    await undo();
    expect(board.writes).toEqual([]);
    expect(xs("a")).toEqual([77]);
  });
});
