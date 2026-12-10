// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { renderBoardSvg } from "../../../shared/whiteboard-render";
import { WHITEBOARD_LIMITS, type WhiteboardBrand, type WhiteboardElement, type WhiteboardTable as TableElement } from "../../../shared/whiteboard";
import { WhiteboardElementView } from "./WhiteboardElement";

const table = (extra: Partial<TableElement> = {}): TableElement => ({
  id: "t1", page: "p1", z: "a", rev: 1, by: { kind: "bot", id: "kiwi" }, updatedAt: 1, type: "table", x: 10, y: 20, w: 400,
  rows: [["Plan", "Price", "Seats"], ["Free", "0", "1"], ["Team", "9", "10"]],
  fills: [{ r: 1, c: 0, color: "green" }, { r: 2, c: 1, color: "brand:accent" }],
  ...extra,
});
const BRAND: WhiteboardBrand = { colors: { accent: "#ff6600" } };

let host: HTMLDivElement;
let root: Root;
const draw = (el: WhiteboardElement, brand?: WhiteboardBrand) => act(() => { root.render(createElement(WhiteboardElementView, { el, ...(brand ? { brand } : {}) })); });
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe("table (AC-43)", () => {
  it("shows a header row of th cells and the other rows of td cells", async () => {
    await draw(table());
    expect([...host.querySelectorAll("th")].map((cell) => cell.textContent)).toEqual(["Plan", "Price", "Seats"]);
    expect(host.querySelectorAll("tr")).toHaveLength(3);
    expect(host.querySelectorAll("td")).toHaveLength(6);
    expect(host.querySelector("th")!.getAttribute("style")).toContain("font-weight: 700");
  });

  it("fills a cell from the palette and from the brand colours of the board", async () => {
    await draw(table(), BRAND);
    const cells = [...host.querySelectorAll("td")];
    expect(cells[0]!.getAttribute("style")).toContain("var(--wb-fill-green)");
    expect(cells[4]!.getAttribute("style")).toContain("#ff6600");
    expect(cells[1]!.getAttribute("style")).toContain("var(--wb-fill-white)");
  });

  it("falls back to white for a brand colour that the board does not have", async () => {
    await draw(table());
    expect([...host.querySelectorAll("td")][4]!.getAttribute("style")).toContain("var(--wb-fill-white)");
  });

  it("shows the largest table the limits allow: 30 rows and 8 columns", async () => {
    const rows = Array.from({ length: WHITEBOARD_LIMITS.tableRows }, (_, r) => Array.from({ length: WHITEBOARD_LIMITS.tableCols }, (_, c) => `r${r}c${c}`));
    await draw(table({ rows, fills: [], w: 1200 }));
    expect(host.querySelectorAll("tr")).toHaveLength(30);
    expect(host.querySelectorAll("th")).toHaveLength(8);
    expect(host.querySelectorAll("td")).toHaveLength(29 * 8);
  });

  it("draws the same cells and fills as the server picture", async () => {
    const svg = renderBoardSvg([table()], { brand: BRAND });
    const cellRects = [...svg.matchAll(/<rect [^>]*stroke-opacity="0.35"/g)];
    expect(cellRects).toHaveLength(9);
    expect(svg).toContain('fill="#ff6600"');
    expect(svg).toContain('font-weight="700"');
  });
});
