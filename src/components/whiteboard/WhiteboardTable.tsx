import type { WhiteboardBrand, WhiteboardTable as TableElement } from "../../../shared/whiteboard";
import { tableLayout, WHITEBOARD_CELL_PADDING, WHITEBOARD_CELL_SIZE, WHITEBOARD_LINE_HEIGHT, WHITEBOARD_TEXT_PX } from "../../../shared/whiteboard-geometry";
import { fillCss } from "./whiteboard-model";

const INK = "var(--wb-ink-ink)";
const EDGE = "color-mix(in srgb, var(--wb-ink-ink) 35%, transparent)";

/** A table of a whiteboard: the first row is the header row, each cell can have a fill from the palette. The widths and
 * the row heights come from the same function that the server's picture uses. */
export function WhiteboardTable({ el, brand }: { el: TableElement; brand?: WhiteboardBrand }) {
  const { colWidth, rowHeights } = tableLayout(el);
  const columns = Math.max(1, ...el.rows.map((row) => row.length));
  const fills = new Map((el.fills ?? []).map((one) => [`${one.r},${one.c}`, one.color] as const));
  const cellStyle = (r: number, c: number) => ({
    width: colWidth,
    padding: WHITEBOARD_CELL_PADDING,
    border: `1px solid ${EDGE}`,
    background: fillCss(fills.get(`${r},${c}`), brand),
    color: INK,
    fontSize: WHITEBOARD_TEXT_PX[WHITEBOARD_CELL_SIZE],
    lineHeight: WHITEBOARD_LINE_HEIGHT,
    fontWeight: r === 0 ? 700 : 400,
    textAlign: "left" as const,
    whiteSpace: "pre-wrap" as const,
    overflowWrap: "anywhere" as const,
  });
  return (
    <table data-wb-table className="border-collapse" style={{ width: el.w, tableLayout: "fixed" }}>
      <tbody>
        {el.rows.map((row, r) => (
          <tr key={r} style={{ height: rowHeights[r] }}>
            {Array.from({ length: columns }, (_, c) => (r === 0
              ? <th key={c} scope="col" className="overflow-hidden align-middle" style={cellStyle(r, c)}>{row[c] ?? ""}</th>
              : <td key={c} className="overflow-hidden align-middle" style={cellStyle(r, c)}>{row[c] ?? ""}</td>))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
