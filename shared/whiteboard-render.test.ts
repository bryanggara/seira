import { describe, expect, it } from "vitest";

import { WHITEBOARD_PALETTE } from "./whiteboard-palette.ts";
import { renderBoardSvg } from "./whiteboard-render.ts";
import { newRouteBudget, ROUTE_BUDGET } from "./whiteboard-route.ts";
import { WHITEBOARD_LIMITS } from "./whiteboard.ts";
import type { WhiteboardArrow, WhiteboardElement, WhiteboardShapeKind, WhiteboardSticky } from "./whiteboard.ts";

const base = { page: "p1", z: "a", rev: 1, by: { kind: "person", id: "u" }, updatedAt: 0 } as const;
const sticky = (id: string, x: number, y: number, text = "", z = "a", extra: Partial<WhiteboardSticky> = {}): WhiteboardSticky =>
  ({ ...base, id, z, type: "sticky", x, y, w: 100, h: 80, text, color: "yellow", ...extra });
const arrow = (extra: Partial<WhiteboardArrow> = {}): WhiteboardArrow =>
  ({ ...base, id: "e", type: "arrow", from: { id: "a", side: "right" }, to: { id: "b", side: "left" }, ...extra });
const count = (svg: string, needle: string) => svg.split(needle).length - 1;

describe("renderBoardSvg: document", () => {
  it("returns a standalone svg with a viewBox around the elements plus padding", () => {
    const svg = renderBoardSvg([sticky("a", 100, 200)]);
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="68 168 164 144"')).toBe(true);
    expect(svg.endsWith("</svg>")).toBe(true);
    expect(svg).toContain('width="164" height="144"');
  });

  it("honours padding and background", () => {
    const svg = renderBoardSvg([sticky("a", 0, 0)], { padding: 10, background: false });
    expect(svg).toContain('viewBox="-10 -10 120 100"');
    expect(svg).not.toContain(WHITEBOARD_PALETTE.light.background);
    expect(renderBoardSvg([sticky("a", 0, 0)])).toContain(`fill="${WHITEBOARD_PALETTE.light.background}"`);
  });

  it("renders an empty page", () => {
    const svg = renderBoardSvg([]);
    expect(svg).toContain("<svg");
    expect(svg).toContain('viewBox="-32 -32 64 64"');
  });

  it("gives the same output for the same input", () => {
    const page = [sticky("a", 0, 0, "Hello"), sticky("b", 300, 0, "World"), arrow()];
    expect(renderBoardSvg(page)).toBe(renderBoardSvg(structuredClone(page)));
  });

  it("uses theme colours and only palette colours", () => {
    const page: WhiteboardElement[] = [sticky("a", 0, 0, "x"), sticky("b", 300, 0, "y", "b", { color: "pink" }), arrow({ color: "red" })];
    for (const theme of ["light", "dark"] as const) {
      const svg = renderBoardSvg(page, { theme });
      const palette = WHITEBOARD_PALETTE[theme];
      const allowed = new Set<string>([...Object.values(palette.fills), ...Object.values(palette.inks), palette.muted, palette.background]);
      const found = svg.match(/#[0-9a-fA-F]{6}/g) ?? [];
      expect(found.length).toBeGreaterThan(0);
      for (const color of found) expect(allowed.has(color), `${theme} ${color}`).toBe(true);
    }
    expect(renderBoardSvg(page, { theme: "dark" })).toContain(WHITEBOARD_PALETTE.dark.fills.yellow);
  });

  it("uses a brand colour", () => {
    const svg = renderBoardSvg([sticky("a", 0, 0, "x", "a", { color: "brand:brand" })], { brand: { colors: { brand: "#123456" } } });
    expect(svg).toContain('fill="#123456"');
  });

  it("draws in ascending z, then by id", () => {
    const svg = renderBoardSvg([sticky("late", 0, 0, "LATE", "c"), sticky("early", 200, 0, "EARLY", "a"), sticky("mid", 400, 0, "MID", "b")]);
    expect(svg.indexOf("EARLY")).toBeLessThan(svg.indexOf("MID"));
    expect(svg.indexOf("MID")).toBeLessThan(svg.indexOf("LATE"));
  });
});

describe("renderBoardSvg: escaping", () => {
  it("escapes <, &, quotes and apostrophes in text", () => {
    const svg = renderBoardSvg([{ ...base, id: "t", type: "text", x: 0, y: 0, w: 1_000, text: `<script>alert("x")</script> & 'q'` }]);
    expect(svg).not.toContain("<script");
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).toContain("&amp;");
    expect(svg).toContain("&quot;x&quot;");
    expect(svg).toContain("&#39;q&#39;");
  });

  it("escapes titles, labels, alt text, table cells and image urls", () => {
    const evil = `"><img onerror=x>`;
    const page: WhiteboardElement[] = [
      { ...base, id: "f", type: "frame", x: 0, y: 0, w: 500, h: 500, title: evil },
      sticky("a", 10, 10), sticky("b", 300, 10, "", "b"),
      arrow({ label: evil }),
      { ...base, id: "i", type: "image", x: 10, y: 200, w: 100, h: 100, alt: evil, attachment: "a.png" },
      { ...base, id: "t", type: "table", x: 200, y: 200, w: 200, rows: [[evil]] },
    ];
    const svg = renderBoardSvg(page, { imageUrl: () => `https://x.test/"onload="y` });
    expect(svg).not.toContain("<img");
    expect(svg).not.toContain('onload="y');
    expect(svg).toContain("&quot;&gt;&lt;img onerror=x&gt;");
  });

  it("removes control characters", () => {
    expect(renderBoardSvg([sticky("a", 0, 0, "a\u0001b")])).toContain("ab");
  });
});

describe("renderBoardSvg: elements", () => {
  it("draws a frame with its title above", () => {
    const svg = renderBoardSvg([{ ...base, id: "f", type: "frame", x: 0, y: 100, w: 300, h: 200, title: "Phase 1" }]);
    expect(svg).toContain('<rect x="0" y="100" width="300" height="200"');
    expect(svg).toContain('y="92"');
    expect(svg).toContain(">Phase 1</text>");
  });

  it("draws sticky text as tspan lines", () => {
    const svg = renderBoardSvg([sticky("a", 0, 0, "one two three four five six seven eight nine ten eleven twelve")]);
    expect(count(svg, "<tspan")).toBeGreaterThan(1);
    expect(svg).toContain("<text ");
  });

  it("draws every shape kind", () => {
    const kinds: Array<[WhiteboardShapeKind, string]> = [
      ["rect", "<rect"], ["rounded", 'rx="16"'], ["ellipse", "<ellipse"], ["diamond", "<polygon"], ["pill", 'rx="40"'],
      ["database", "<path"], ["cloud", "<path"], ["hexagon", "<polygon"],
    ];
    for (const [kind, marker] of kinds) {
      const svg = renderBoardSvg([{ ...base, id: "s", type: "shape", kind, x: 0, y: 0, w: 200, h: 80, text: "Label", fill: "blue" }]);
      expect(svg, kind).toContain(marker);
      expect(svg, kind).toContain(">Label</tspan>");
      expect(svg, kind).toContain(`fill="${WHITEBOARD_PALETTE.light.fills.blue}"`);
    }
  });

  it("draws text with size, weight and alignment", () => {
    const svg = renderBoardSvg([{ ...base, id: "t", type: "text", x: 10, y: 10, w: 300, text: "Title", size: "xl", weight: "bold", align: "center", color: "purple" }]);
    expect(svg).toContain('font-size="40"');
    expect(svg).toContain('font-weight="700"');
    expect(svg).toContain('text-anchor="middle"');
    expect(svg).toContain(WHITEBOARD_PALETTE.light.inks.purple);
  });

  it("draws the hint in the muted colour when the text is empty", () => {
    const svg = renderBoardSvg([sticky("a", 0, 0, "", "a", { hint: "Goal" })]);
    expect(svg).toContain(">Goal</tspan>");
    expect(svg).toContain(`fill="${WHITEBOARD_PALETTE.light.muted}"`);
    expect(renderBoardSvg([sticky("a", 0, 0, "Real", "a", { hint: "Goal" })])).not.toContain("Goal");
  });

  it("draws an arrow with a head, and both heads, and none", () => {
    const page = (extra: Partial<WhiteboardArrow>) => [sticky("a", 0, 0), sticky("b", 400, 0, "", "b"), arrow(extra)];
    expect(count(renderBoardSvg(page({})), "<polygon")).toBe(1);
    expect(count(renderBoardSvg(page({ head: "both" })), "<polygon")).toBe(2);
    expect(count(renderBoardSvg(page({ head: "none" })), "<polygon")).toBe(0);
    const svg = renderBoardSvg(page({}));
    expect(svg).toContain('<polyline points="100,40 400,40"');
    expect(svg).not.toContain("stroke-dasharray");
  });

  it("draws a dashed arrow with a label on a background", () => {
    const svg = renderBoardSvg([sticky("a", 0, 0), sticky("b", 400, 0, "", "b"), arrow({ dash: true, label: "sends" })]);
    expect(svg).toContain('stroke-dasharray="8 6"');
    expect(svg).toContain(">sends</tspan>");
    expect(svg).toContain(`rx="4" fill="${WHITEBOARD_PALETTE.light.background}"`);
  });

  it("routes an elbow arrow around a sticky", () => {
    const page = [sticky("a", 0, 0), sticky("b", 400, 0, "", "b"), sticky("wall", 180, -20, "", "c", { w: 100, h: 120 }), arrow({ route: "elbow" })];
    const svg = renderBoardSvg(page);
    const points = /<polyline points="([^"]+)"/.exec(svg)![1]!.split(" ");
    expect(points.length).toBeGreaterThan(2);
  });

  it("skips an arrow whose end is gone", () => {
    const svg = renderBoardSvg([sticky("a", 0, 0), arrow()]);
    expect(svg).not.toContain("<polyline");
  });

  it("draws a stroke as a smooth path", () => {
    const svg = renderBoardSvg([{ ...base, id: "k", type: "stroke", x: 100, y: 100, points: [0, 0, 10, 20, 30, 20, 50, 0], color: "green", width: 3 }]);
    expect(svg).toContain('<path d="M100,100 Q110,120 120,120 Q130,120 140,110 L150,100"');
    expect(svg).toContain('stroke-width="3"');
    expect(svg).toContain('stroke-linecap="round"');
  });

  it("draws an image from its attachment", () => {
    const svg = renderBoardSvg([{ ...base, id: "i", type: "image", x: 0, y: 0, w: 100, h: 50, alt: "Chart", attachment: "up/chart.png" }], { imageUrl: (a) => `/files/${a}` });
    expect(svg).toContain('<image href="/files/up/chart.png" x="0" y="0" width="100" height="50"');
  });

  it("draws a doodle as a data url of the clean svg", () => {
    const doodle = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
    const svg = renderBoardSvg([{ ...base, id: "i", type: "image", x: 0, y: 0, w: 100, h: 50, alt: "Dot", svg: doodle }]);
    const href = /href="data:image\/svg\+xml;base64,([^"]+)"/.exec(svg)![1]!;
    expect(atob(href)).toBe('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>');
  });

  it("draws a placeholder with the alt text when the picture cannot show", () => {
    const refusedDoodle = renderBoardSvg([{ ...base, id: "i", type: "image", x: 0, y: 0, w: 100, h: 50, alt: "Evil", svg: "<svg><script/></svg>" }]);
    expect(refusedDoodle).not.toContain("<image");
    expect(refusedDoodle).toContain(">Evil</tspan>");
    const noUrl = renderBoardSvg([{ ...base, id: "i", type: "image", x: 0, y: 0, w: 100, h: 50, alt: "Lost", attachment: "a.png" }]);
    expect(noUrl).not.toContain("<image");
    expect(noUrl).toContain(">Lost</tspan>");
    expect(renderBoardSvg([{ ...base, id: "i", type: "image", x: 0, y: 0, w: 100, h: 50, alt: "Gone", attachment: "a.png" }], { imageUrl: () => null })).toContain(">Gone</tspan>");
  });

  it("draws a table with a bold header and cell fills", () => {
    const svg = renderBoardSvg([{
      ...base, id: "t", type: "table", x: 0, y: 0, w: 200, rows: [["Name", "Age"], ["Ann", "3"]], fills: [{ r: 1, c: 1, color: "green" }],
    }]);
    expect(count(svg, "<rect") - 1).toBe(4);
    expect(svg).toContain('font-weight="700"');
    expect(count(svg, 'font-weight="700"')).toBe(2);
    expect(svg).toContain(`fill="${WHITEBOARD_PALETTE.light.fills.green}"`);
    expect(svg).toContain(">Ann</tspan>");
  });
});

describe("renderBoardSvg: element cap", () => {
  const many = (n: number): WhiteboardElement[] =>
    Array.from({ length: n }, (_, i) => sticky(`s${String(i).padStart(4, "0")}`, (i % 50) * 120, Math.floor(i / 50) * 100, `n${i}`, `z${String(i).padStart(4, "0")}`, { w: 100, h: 80 }));

  it("keeps the largest elements and draws them in z order", () => {
    const page = [...many(10), sticky("big", 5_000, 0, "BIG", "zzzz", { w: 500, h: 500 }), sticky("big2", 6_000, 0, "BIG2", "a", { w: 400, h: 400 })];
    const svg = renderBoardSvg(page, { maxElements: 2 });
    expect(svg).toContain("BIG");
    expect(svg).toContain("BIG2");
    expect(svg).not.toContain(">n3<");
    expect(svg.indexOf("BIG2")).toBeLessThan(svg.indexOf(">BIG<"));
  });

  it("caps a thumbnail at 1,000 elements", () => {
    const svg = renderBoardSvg(many(1_500), { maxElements: WHITEBOARD_LIMITS.thumbnailElements });
    expect(count(svg, "<text ")).toBe(1_000);
    expect(count(renderBoardSvg(many(1_500)), "<text ")).toBe(1_500);
  });
});

describe("renderBoardSvg: bounded work", () => {
  const bigPage = (): WhiteboardElement[] => {
    const page: WhiteboardElement[] = [];
    for (let i = 0; i < 3_000; i += 1) page.push(sticky(`s${i}`, (i % 60) * 300, Math.floor(i / 60) * 200, "", `z${String(i).padStart(5, "0")}`));
    for (let i = 0; i < 1_000; i += 1) {
      page.push({ ...base, id: `e${i}`, z: `zz${String(i).padStart(5, "0")}`, type: "arrow", from: { id: `s${i}`, side: "bottom" }, to: { id: `s${i + 61}`, side: "top" }, route: "elbow" });
    }
    return page;
  };

  it("routes at most the budget of elbow arrows and draws the rest straight", () => {
    const budget = newRouteBudget();
    const svg = renderBoardSvg(bigPage(), { routeBudget: budget });
    expect(budget.elbows).toBe(0);
    expect(count(svg, "<polyline")).toBe(1_000);
    const straight = [...svg.matchAll(/<polyline points="([^"]+)"/g)].filter((m) => m[1]!.split(" ").length === 2);
    expect(straight.length).toBeGreaterThanOrEqual(1_000 - ROUTE_BUDGET);
  });

  it("builds obstacles from the drawn elements only", () => {
    const wall = sticky("wall", 370, 150, "", "m", { w: 30, h: 20 });
    const arrowTo = arrow({ route: "elbow" });
    const lower = sticky("b", 400, 300, "", "b");
    const a = sticky("a", 0, 0);
    const line = (svg: string) => /<polyline points="([^"]+)"/.exec(svg)![1]!;
    const withWall = renderBoardSvg([a, lower, wall, arrowTo]);
    const capped = renderBoardSvg([a, lower, wall, arrowTo], { maxElements: 3 });
    expect(capped).not.toContain(`x="370" y="150"`);
    expect(line(capped)).toBe(line(renderBoardSvg([a, lower, arrowTo])));
    expect(line(capped)).not.toBe(line(withWall));
  });
});
