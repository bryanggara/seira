import { describe, expect, it } from "vitest";

import { boxLoop, MARKER_FONT_FAMILY, markerLine, markerPath, markerSeed, shapeLoop } from "./whiteboard-marker.ts";
import { renderBoardSvg } from "./whiteboard-render.ts";
import type { WhiteboardElement } from "./whiteboard.ts";

const by = { kind: "bot", id: "kiwi" } as const;
const base = (id: string) => ({ id, page: "p1", z: id, rev: 1, by, updatedAt: 1 });
const sticky = (id: string, style?: "marker"): WhiteboardElement => ({ ...base(id), type: "sticky", x: 0, y: 0, w: 200, h: 120, text: "Plan", color: "yellow", ...(style ? { style } : {}) });
const shape = (id: string, style?: "marker"): WhiteboardElement => ({ ...base(id), type: "shape", kind: "ellipse", x: 0, y: 0, w: 200, h: 120, text: "Hi", ...(style ? { style } : {}) });
const frame = (id: string, style?: "marker"): WhiteboardElement => ({ ...base(id), type: "frame", x: 0, y: 0, w: 300, h: 200, title: "Goals", ...(style ? { style } : {}) });
const arrow = (id: string, style?: "marker"): WhiteboardElement => ({ ...base(id), type: "arrow", from: { x: 0, y: 0 }, to: { x: 200, y: 100 }, label: "next", ...(style ? { style } : {}) });
const text = (id: string, style?: "marker"): WhiteboardElement => ({ ...base(id), type: "text", x: 0, y: 0, w: 200, text: "Hello", ...(style ? { style } : {}) });

describe("marker style (AC-36)", () => {
  it("draws the same wobble for the same id every time and another wobble for another id", () => {
    const loop = boxLoop({ x: 0, y: 0, w: 200, h: 120 });
    expect(markerPath(loop, "a", true)).toBe(markerPath(loop, "a", true));
    expect(markerPath(loop, "a", true)).not.toBe(markerPath(loop, "b", true));
    expect(markerSeed("a")).toBe(markerSeed("a"));
  });

  it("makes a closed marker path for each shape kind and a line for an arrow", () => {
    for (const kind of ["rect", "rounded", "ellipse", "diamond", "pill", "database", "cloud", "hexagon"] as const) {
      expect(markerPath(shapeLoop(kind, { x: 0, y: 0, w: 160, h: 100 }), "s", true), kind).toMatch(/^M[\d.,\- L]+Z$/);
    }
    expect(markerLine([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }], "arrow")).toMatch(/^M.* Z$/);
    expect(markerPath([{ x: 0, y: 0 }], "one", false)).toBe("");
  });

  it("draws a marker outline and the hand font in renderBoardSvg for each element with style marker", () => {
    for (const make of [sticky, shape, frame, arrow, text]) {
      const clean = renderBoardSvg([make("e1")]);
      const hand = renderBoardSvg([make("e1", "marker")]);
      expect(clean, make.name).not.toContain("Caveat");
      expect(hand, make.name).toContain(`font-family="${MARKER_FONT_FAMILY}"`);
      if (make !== text) expect(hand, make.name).toMatch(/<path d="M[^"]+Z" fill=/);
    }
  });

  it("leaves a page without a marker element exactly as before", () => {
    const svg = renderBoardSvg([sticky("a"), shape("b"), arrow("c")]);
    expect(svg).not.toContain("<path d=\"M");
    expect(svg).not.toContain("Caveat");
    expect(renderBoardSvg([sticky("a"), shape("b"), arrow("c")])).toBe(svg);
  });
});
