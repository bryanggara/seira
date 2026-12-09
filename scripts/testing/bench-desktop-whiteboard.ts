// The whiteboard half of scripts/bench-desktop.ts: a generated board that the preview serves in place of the server,
// and the hook that opens it in the pane of a production build.
import { renderBoardSvg } from "../../shared/whiteboard-render.ts";
import type { WhiteboardElement } from "../../shared/whiteboard.ts";

export const BENCH_BOARD_ID = "bench-board";
const COLUMNS = 80;
const CELL = { w: 240, h: 200 };

const person = { kind: "person" as const, id: "bench" };

/** `count` elements in a grid: a sticky note, a rectangle and a line of text in turn. */
export function benchBoard(count: number, threadId: string) {
  const elements = Array.from({ length: count }, (_, i) => {
    const base = { id: `e${i}`, page: "p1", z: `a${String(i).padStart(6, "0")}`, rev: 1, by: person, updatedAt: 1, x: (i % COLUMNS) * CELL.w, y: Math.floor(i / COLUMNS) * CELL.h };
    if (i % 3 === 0) return { ...base, type: "sticky", w: 200, h: 160, text: `Note ${i}`, color: "yellow" };
    if (i % 3 === 1) return { ...base, type: "shape", kind: "rect", w: 200, h: 140, text: `Box ${i}`, fill: "blue", stroke: "ink" };
    return { ...base, type: "text", w: 200, text: `Line ${i}` };
  });
  return {
    id: BENCH_BOARD_ID, threadId, title: "Bench board", pages: [{ id: "p1", name: "Page 1", at: 0 }], seq: 1, elementCount: count,
    createdBy: person, createdAt: 1, updatedAt: 1, page: "p1", elements, claims: [],
  };
}

const pictures = new WeakMap<object, string>();

/** What the preview answers for a whiteboard read: the whole board, an empty change list, and the picture of the page
 * (a string, which the preview sends as an SVG). */
export function benchBoardAnswer(path: string, board: ReturnType<typeof benchBoard>): unknown {
  const [route] = path.split("?");
  if (route === `/api/whiteboards/${BENCH_BOARD_ID}/pages/p1/svg`) {
    if (!pictures.has(board)) pictures.set(board, renderBoardSvg(board.elements as unknown as WhiteboardElement[]));
    return pictures.get(board);
  }
  if (route === `/api/whiteboards/${BENCH_BOARD_ID}`) return board;
  if (route === `/api/whiteboards/${BENCH_BOARD_ID}/changes`) return { seq: board.seq, elements: [], removed: [] };
  return undefined;
}

/** A build plugin that hands the page `openWhiteboard`, so a production build can open a board without a chat card. */
export const openWhiteboardHook = {
  name: "bench-open-whiteboard",
  enforce: "post" as const,
  transform(code: string, id: string) {
    if (!id.endsWith("/src/lib/whiteboard-open.ts")) return null;
    return { code: `${code}\nwindow.__benchOpenWhiteboard = openWhiteboard;\n`, map: null };
  },
};
