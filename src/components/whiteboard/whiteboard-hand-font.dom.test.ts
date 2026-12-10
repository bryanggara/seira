// @vitest-environment happy-dom
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WhiteboardElement } from "../../../shared/whiteboard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const by = { kind: "person", id: "ana" } as const;
const sticky = (id: string, style?: "marker"): WhiteboardElement =>
  ({ id, page: "p1", z: id, rev: 1, by, updatedAt: 1, type: "sticky", x: 0, y: 0, w: 100, h: 100, text: id, color: "yellow", ...(style ? { style } : {}) }) as WhiteboardElement;
const page = (...elements: WhiteboardElement[]): ReadonlyMap<string, WhiteboardElement> => new Map(elements.map((el) => [el.id, el]));

const loads = { constructed: 0, added: 0 };
let host: HTMLDivElement;
let root: Root;
let show: (elements: ReadonlyMap<string, WhiteboardElement>) => Promise<void>;
let act: typeof import("react").act;

beforeEach(async () => {
  loads.constructed = 0;
  loads.added = 0;
  vi.stubGlobal("FontFace", class { constructor() { loads.constructed += 1; } load() { return Promise.resolve(this); } });
  Object.defineProperty(document, "fonts", { configurable: true, value: { add: () => { loads.added += 1; } } });
  vi.resetModules();
  const react = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { useHandFont } = await import("./whiteboard-hand-font");
  act = react.act;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const Probe = ({ elements }: { elements: ReadonlyMap<string, WhiteboardElement> }) => { useHandFont(elements); return null; };
  show = async (elements) => {
    await act(async () => { root.render(react.createElement(Probe, { elements })); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  };
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("hand font (AC-36)", () => {
  it("does not load the font while no element of the page has style marker", async () => {
    await show(page(sticky("a"), sticky("b")));
    expect(loads).toEqual({ constructed: 0, added: 0 });
  });

  it("loads the font once when a marker element appears, and not again for later changes", async () => {
    await show(page(sticky("a")));
    await show(page(sticky("a"), sticky("m", "marker")));
    expect(loads).toEqual({ constructed: 1, added: 1 });
    await show(page(sticky("a"), sticky("m", "marker"), sticky("n", "marker")));
    await show(page(sticky("a")));
    await show(page(sticky("a"), sticky("m", "marker")));
    expect(loads).toEqual({ constructed: 1, added: 1 });
  });

  it("loads nothing on a page switch to a page with no marker element", async () => {
    await show(page(sticky("m", "marker")));
    expect(loads.constructed).toBe(1);
    await show(page(sticky("plain")));
    expect(loads.constructed).toBe(1);
  });
});
