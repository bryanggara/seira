// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/locales/en.json";
import type { WhiteboardClaim, WhiteboardElement } from "../../../shared/whiteboard";

const fixture = vi.hoisted(() => ({
  api: vi.fn(async (..._args: unknown[]) => ({}) as unknown),
  listeners: new Set<{ onFrame: (frame: unknown) => void; onMissedFrames?: () => void }>(),
  shapeCalls: new Map<number, number>(),
  simplified: [] as number[][],
}));
vi.mock("@/state/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/state/api")>(),
  api: (...args: unknown[]) => fixture.api(...args),
}));
vi.mock("@/lib/live-events", () => ({
  listenLiveFrames: (listener: { onFrame: (frame: unknown) => void; onMissedFrames?: () => void }) => {
    fixture.listeners.add(listener);
    return () => { fixture.listeners.delete(listener); };
  },
}));
vi.mock("@/state/store", () => ({ useStore: () => ({ state: { bots: [] }, dispatch: () => {} }) }));
vi.mock("../../../shared/whiteboard-shape", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../shared/whiteboard-shape")>();
  return { ...real, shapeGeometry: (...args: Parameters<typeof real.shapeGeometry>) => { fixture.shapeCalls.set(args[1].w, (fixture.shapeCalls.get(args[1].w) ?? 0) + 1); return real.shapeGeometry(...args); } };
});
vi.mock("../../../shared/whiteboard-stroke", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../shared/whiteboard-stroke")>();
  return { ...real, simplifyStroke: (points: number[], ...rest: unknown[]) => { fixture.simplified.push([...points]); return (real.simplifyStroke as (...args: unknown[]) => number[])(points, ...rest); } };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { WhiteboardPane } = await import("./WhiteboardPane");
const { applyWhiteboardFrame, resetWhiteboardsForTest, whiteboardView } = await import("@/state/whiteboards");
const { openPageFor } = await import("@/lib/open-page");

const by = { kind: "person" as const, id: "ana" };
const sticky = (id: string, x: number, extra: Record<string, unknown> = {}): WhiteboardElement =>
  ({ id, page: "p1", z: `V${id}`, rev: 1, by, updatedAt: 1, type: "sticky", x, y: 0, w: 200, h: 160, text: id, color: "yellow", ...extra }) as WhiteboardElement;

const THREAD = "t1";
let host: HTMLDivElement;
let root: Root;
let revs: Map<string, number>;

function serve(elements: WhiteboardElement[], claims: WhiteboardClaim[] = []) {
  revs = new Map(elements.map((el) => [el.id, el.rev]));
  fixture.api.mockImplementation(async (path: unknown, init?: unknown) => {
    const url = String(path);
    if (url.startsWith("/api/whiteboards/wb1/changes")) return { seq: whiteboardView("wb1").seq, elements: [], removed: [] };
    if (url.startsWith("/api/whiteboards/wb1/write")) {
      const ops = (JSON.parse((init as RequestInit).body as string) as { ops: Array<{ op: string; id?: string; element?: { id: string } }> }).ops;
      const next: Record<string, number> = {};
      for (const op of ops) {
        const id = op.op === "add" ? op.element!.id : op.id!;
        next[id] = (revs.get(id) ?? 0) + 1;
        revs.set(id, next[id]!);
      }
      return { writeId: "w", seq: whiteboardView("wb1").seq + 1, revs: next, added: [], changed: [], removed: [], issues: [], moreIssues: 0 };
    }
    if (url.startsWith("/api/whiteboards/wb1/typing")) return { ok: true };
    if (url.startsWith("/api/whiteboards/wb1")) {
      return {
        id: "wb1", threadId: THREAD, title: "Plan", pages: [{ id: "p1", name: "Page 1", at: 0 }], seq: 1, elementCount: elements.length,
        createdBy: by, createdAt: 1, updatedAt: 1, page: "p1", elements, claims,
      };
    }
    throw new Error(`unexpected request ${url}`);
  });
}

async function mount(elements: WhiteboardElement[], options: { canWrite?: boolean; claims?: WhiteboardClaim[] } = {}) {
  serve(elements, options.claims);
  await act(async () => root.render(createElement(WhiteboardPane, { threadId: THREAD, boardId: "wb1", canWrite: options.canWrite ?? true, onClose: () => {} })));
  await vi.waitFor(() => expect(host.querySelector("[data-wb-canvas]")).not.toBeNull());
}

const canvas = () => host.querySelector<HTMLElement>("[data-wb-canvas]")!;
const element = (id: string) => host.querySelector<HTMLElement>(`[data-wb-id="${id}"]`)!;
const writes = () => fixture.api.mock.calls.filter(([path]) => String(path).startsWith("/api/whiteboards/wb1/write"))
  .map(([, init]) => (JSON.parse((init as RequestInit).body as string) as { ops: Array<Record<string, unknown>> }).ops);
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

async function key(target: Element, name: string, extra: KeyboardEventInit = {}) {
  await act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...extra })); });
  await settle();
}
async function pointer(target: Element, type: "pointerdown" | "pointermove" | "pointerup", x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  Object.defineProperty(event, "pointerId", { value: 1 });
  await act(async () => { target.dispatchEvent(event); });
}
const tool = (id: string) => host.querySelector<HTMLButtonElement>(`button[data-wb-tool="${id}"]`)!;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  fixture.api.mockReset();
  fixture.listeners.clear();
  fixture.shapeCalls.clear();
  fixture.simplified.length = 0;
  resetWhiteboardsForTest();
  localStorage.clear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetWhiteboardsForTest();
  vi.useRealTimers();
});

describe("whiteboard pane", () => {
  it("shows an SVG doodle only through an img element (AC-10)", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script><circle r="4"/></svg>';
    await mount([{ id: "pic", page: "p1", z: "V", rev: 1, by, updatedAt: 1, type: "image", x: 0, y: 0, w: 100, h: 100, alt: "A doodle", svg } as WhiteboardElement]);
    const frame = element("pic");
    const img = frame.querySelector("img")!;
    expect(img.getAttribute("src")).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(img.getAttribute("alt")).toBe("A doodle");
    expect(frame.querySelector("svg, script, circle")).toBeNull();
    expect(host.innerHTML).not.toContain("alert(1)");
  });

  it("shows one line, one action and one character on an empty page, and the action adds a note (AC-37)", async () => {
    await mount([]);
    const empty = host.querySelector("[data-wb-empty]")!;
    expect(empty.textContent).toContain(en["whiteboard.empty"]);
    expect(empty.querySelectorAll("button")).toHaveLength(1);
    expect(empty.querySelectorAll("p")).toHaveLength(1);
    expect(empty.querySelectorAll("svg, img, canvas").length).toBeLessThanOrEqual(3);
    await act(async () => empty.querySelector("button")!.click());
    await settle();
    expect(writes()).toHaveLength(1);
    expect(writes()[0]![0]).toMatchObject({ op: "add", element: { type: "sticky" } });
    expect(host.querySelector("textarea[data-wb-editor]")).not.toBeNull();
  });

  it("shows the tools disabled and refuses every change for a person who can only look (AC-08)", async () => {
    await mount([sticky("a", 0)], { canWrite: false });
    expect(tool("sticky").getAttribute("aria-disabled")).toBe("true");
    expect(tool("sticky").title).toBe(en["whiteboard.tool.viewOnly"]);
    expect(tool("select").getAttribute("aria-disabled")).toBeNull();
    await key(canvas(), "s");
    expect(tool("sticky").getAttribute("aria-pressed")).toBe("false");
    await act(async () => { element("a").dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    expect(host.querySelector("textarea")).toBeNull();
    await pointer(element("a"), "pointerdown", 10, 10);
    await pointer(canvas(), "pointermove", 80, 80);
    await pointer(canvas(), "pointerup", 80, 80);
    await key(canvas(), "Delete");
    await key(canvas(), "ArrowRight");
    expect(writes()).toHaveLength(0);
  });

  it("shows a hint, not text, until text exists, and offers it as the placeholder when editing (AC-28)", async () => {
    await mount([sticky("a", 0, { text: "", hint: "Name the goal" }), sticky("b", 300, { text: "Done", hint: "Unused" })]);
    const hinted = element("a").querySelector<HTMLElement>("[data-hint='true']")!;
    expect(hinted.textContent).toBe("Name the goal");
    expect(element("b").querySelector("[data-hint]")).toBeNull();
    expect(element("b").textContent).toBe("Done");
    await act(async () => { element("a").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 5, clientY: 5 })); });
    const editor = host.querySelector<HTMLTextAreaElement>("textarea[data-wb-editor]")!;
    expect(editor.value).toBe("");
    expect(editor.placeholder).toBe("Name the goal");
  });

  it("draws a dashed frame with the bot's avatar while a bot holds an area, and removes it when the claim ends (AC-14)", async () => {
    await mount([sticky("a", 0)]);
    const claim: WhiteboardClaim = { botId: "rai", page: "p1", area: { x: 0, y: 0, w: 300, h: 200 }, expiresAt: Date.now() + 120_000 };
    await act(async () => { applyWhiteboardFrame({ kind: "whiteboard.claim", boardId: "wb1", threadId: THREAD, botId: "rai", claim }); });
    const frame = host.querySelector<HTMLElement>('[data-wb-claim="rai"]')!;
    expect(frame.getAttribute("aria-label")).toBe(en["whiteboard.claim"].replace("{bot}", en["whiteboard.someBot"]));
    expect(frame.querySelector('[role="img"]')).not.toBeNull();
    await act(async () => { applyWhiteboardFrame({ kind: "whiteboard.claim", boardId: "wb1", threadId: THREAD, botId: "rai", claim: null }); });
    expect(host.querySelector("[data-wb-claim]")).toBeNull();
  });

  it("marks an element a bot changed for 2 seconds, with no motion under reduced motion (AC-39)", async () => {
    await mount([sticky("a", 0)]);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await act(async () => {
      applyWhiteboardFrame({ kind: "whiteboard.changed", boardId: "wb1", threadId: THREAD, boardSeq: 2, elements: [sticky("a", 0, { rev: 2, text: "new", by: { kind: "bot", id: "rai" } })], removed: [] });
    });
    const mark = host.querySelector<HTMLElement>('[data-wb-mark="a"]')!;
    expect(mark).not.toBeNull();
    expect(mark.className).toContain("motion-reduce:animate-none");
    expect(mark.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe(en["whiteboard.marked"].replace("{bot}", en["whiteboard.someBot"]));
    await act(async () => { vi.advanceTimersByTime(1_900); });
    expect(host.querySelector("[data-wb-mark]")).not.toBeNull();
    await act(async () => { vi.advanceTimersByTime(200); });
    expect(host.querySelector("[data-wb-mark]")).toBeNull();
  });

  it("lists the elements of the page as text in reading order in the Outline view (AC-40)", async () => {
    await mount([sticky("c", 600), sticky("a", 0), sticky("b", 300, { text: "", hint: "Maybe this" })]);
    const toggle = [...host.querySelectorAll("button")].find((button) => button.textContent?.includes(en["whiteboard.outline"]))!;
    await act(async () => toggle.click());
    const items = [...host.querySelectorAll<HTMLElement>("[data-wb-outline-item]")];
    expect(items.map((item) => item.dataset.wbOutlineItem)).toEqual(["a", "b", "c"]);
    expect(items[0]!.textContent).toContain("a");
    expect(items[1]!.textContent).toContain("Maybe this");
    expect(host.querySelector("[data-wb-canvas]")).toBeNull();
    await act(async () => items[2]!.querySelector("button")!.click());
    expect(host.querySelector("[data-wb-outline]")).toBeNull();
    expect(host.querySelector('[data-wb-selected="c"]')).not.toBeNull();
  });

  it("lets the person move, resize, create, edit, connect and delete from the keyboard (AC-32)", async () => {
    await mount([sticky("a", 0), sticky("b", 300)]);
    await key(canvas(), "Tab");
    expect(host.querySelector('[data-wb-selected="a"]')).not.toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toContain(en["whiteboard.kind.sticky"]);

    await key(canvas(), "ArrowRight");
    expect(writes().at(-1)).toEqual([{ op: "update", id: "a", set: { x: 8, y: 0 }, ifRev: 1 }]);
    await key(canvas(), "ArrowDown", { shiftKey: true });
    expect(writes().at(-1)).toEqual([{ op: "update", id: "a", set: { x: 8, y: 40 }, ifRev: 2 }]);
    await key(canvas(), "ArrowRight", { altKey: true });
    expect(writes().at(-1)).toEqual([{ op: "update", id: "a", set: { w: 208, h: 160 }, ifRev: 3 }]);

    await key(canvas(), "c");
    expect(host.querySelector('[data-wb-connect-from="a"]')).not.toBeNull();
    await key(canvas(), "Tab");
    await key(canvas(), "Enter");
    expect(writes().at(-1)![0]).toMatchObject({ op: "add", element: { type: "arrow", from: { id: "a" }, to: { id: "b" } } });
    expect(host.querySelector("[data-wb-connect-from]")).toBeNull();

    await key(canvas(), "Escape");
    await key(canvas(), "s");
    expect(tool("sticky").getAttribute("aria-pressed")).toBe("true");
    const before = writes().length;
    await key(canvas(), "Enter");
    expect(writes()).toHaveLength(before + 1);
    expect(writes().at(-1)![0]).toMatchObject({ op: "add", element: { type: "sticky" } });
    expect(host.querySelector("textarea[data-wb-editor]")).not.toBeNull();
  });

  it("opens the text editor with Enter and deletes with Delete (AC-32)", async () => {
    await mount([sticky("a", 0), sticky("b", 300)]);
    await key(canvas(), "Tab");
    await key(canvas(), "Enter");
    expect(host.querySelector("textarea[data-wb-editor]")).not.toBeNull();
    await key(host.querySelector("textarea")!, "Escape");
    await act(async () => { host.querySelector<HTMLElement>("[data-wb-canvas]")!.focus(); });
    await key(canvas(), "Delete");
    expect(writes().at(-1)).toEqual([{ op: "delete", id: "a", ifRev: 1 }]);
  });

  it("undoes the person's own last change with Ctrl+Z, and never a bot's change (AC-33)", async () => {
    await mount([sticky("a", 0), sticky("b", 300)]);
    await key(canvas(), "Tab");
    await key(canvas(), "ArrowRight");
    expect(writes()).toHaveLength(1);
    await key(canvas(), "z", { ctrlKey: true });
    expect(writes()).toHaveLength(2);
    expect(writes()[1]).toEqual([{ op: "update", id: "a", set: { x: 0, y: 0 }, ifRev: 2 }]);

    await key(canvas(), "ArrowDown");
    expect(writes()).toHaveLength(3);
    await act(async () => {
      applyWhiteboardFrame({ kind: "whiteboard.changed", boardId: "wb1", threadId: THREAD, boardSeq: whiteboardView("wb1").seq + 1, elements: [sticky("a", 0, { rev: 9, y: 500, by: { kind: "bot", id: "rai" } })], removed: [] });
    });
    await key(canvas(), "z", { metaKey: true });
    expect(writes()).toHaveLength(3);
  });

  it("undoes the person's own last change with Cmd+Z too, and does nothing for Ctrl+Shift+Z (AC-33)", async () => {
    await mount([sticky("a", 0)]);
    await key(canvas(), "Tab");
    await key(canvas(), "ArrowRight");
    expect(writes()).toHaveLength(1);
    await key(canvas(), "z", { ctrlKey: true, shiftKey: true });
    expect(writes()).toHaveLength(1);
    await key(canvas(), "z", { metaKey: true });
    expect(writes()).toHaveLength(2);
    expect(writes()[1]).toEqual([{ op: "update", id: "a", set: { x: 0, y: 0 }, ifRev: 2 }]);
  });

  it("draws the outline of a marker element as a marker path and its text in the hand font (AC-36)", async () => {
    await mount([sticky("a", 0, { style: "marker", text: "Plan" }), sticky("b", 300)]);
    const marked = element("a");
    expect(marked.querySelector("[data-wb-marker] path")?.getAttribute("d")).toMatch(/^M[^"]+Z$/);
    expect(marked.querySelector<HTMLElement>("[data-wb-box]")!.style.fontFamily).toContain("Caveat");
    expect(element("b").querySelector("[data-wb-marker]")).toBeNull();
    expect(element("b").querySelector<HTMLElement>("[data-wb-box]")!.style.fontFamily).not.toContain("Caveat");
  });

  it("changes only the camera when the person pans or zooms, and renders no element again (AC-52)", async () => {
    const shapes = Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, page: "p1", z: `V${i}`, rev: 1, by, updatedAt: 1, type: "shape", kind: "rect", x: i * 300, y: 0, w: 200 + i, h: 140, text: `S${i}` }) as WhiteboardElement);
    await mount(shapes);
    const world = host.querySelector<HTMLElement>("[data-wb-world]")!;
    const transform = world.style.transform;
    expect(fixture.shapeCalls.size).toBeGreaterThan(0);
    for (let i = 0; i < 20; i++) {
      await act(async () => { canvas().dispatchEvent(new WheelEvent("wheel", { deltaX: 12, deltaY: 6, bubbles: true, cancelable: true })); });
    }
    await act(async () => { canvas().dispatchEvent(new WheelEvent("wheel", { deltaY: -40, ctrlKey: true, bubbles: true, cancelable: true })); });
    await key(canvas(), "+");
    await key(canvas(), "ArrowLeft");
    await key(canvas(), "h");
    await pointer(canvas(), "pointerdown", 100, 100);
    await pointer(canvas(), "pointermove", 160, 140);
    await pointer(canvas(), "pointerup", 160, 140);
    expect(world.style.transform).not.toBe(transform);
    expect([...fixture.shapeCalls.values()].every((count) => count === 1)).toBe(true);
    expect(writes()).toHaveLength(0);
  });

  it("sends exactly one write when a drag, a resize or a pen stroke ends (AC-53)", async () => {
    await mount([sticky("a", 0), sticky("b", 600)]);
    await pointer(element("a"), "pointerdown", 20, 20);
    for (let step = 1; step <= 8; step++) await pointer(canvas(), "pointermove", 20 + step * 10, 20 + step * 5);
    expect(writes()).toHaveLength(0);
    await pointer(canvas(), "pointerup", 100, 60);
    await settle();
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toHaveLength(1);
    expect(writes()[0]![0]).toMatchObject({ op: "update", id: "a" });

    const handle = host.querySelector<HTMLElement>('[data-wb-handle="se"]')!;
    await pointer(handle, "pointerdown", 100, 100);
    for (let step = 1; step <= 8; step++) await pointer(canvas(), "pointermove", 100 + step * 6, 100 + step * 6);
    await pointer(canvas(), "pointerup", 148, 148);
    await settle();
    expect(writes()).toHaveLength(2);
    expect(writes()[1]![0]).toMatchObject({ op: "update", id: "a", set: { w: expect.any(Number), h: expect.any(Number) } });

    await key(canvas(), "p");
    await pointer(canvas(), "pointerdown", 300, 300);
    for (let step = 1; step <= 30; step++) await pointer(canvas(), "pointermove", 300 + step * 5, 300 + Math.round(Math.sin(step / 3) * 20));
    expect(writes()).toHaveLength(2);
    await pointer(canvas(), "pointerup", 450, 300);
    await settle();
    expect(writes()).toHaveLength(3);
    expect(writes()[2]).toHaveLength(1);
    expect(writes()[2]![0]).toMatchObject({ op: "add", element: { type: "stroke" } });
  });

  it("reduces a pen stroke with simplifyStroke before it saves, to integer coordinates (AC-54)", async () => {
    await mount([sticky("a", 0)]);
    await key(canvas(), "p");
    await pointer(canvas(), "pointerdown", 300, 300);
    for (let step = 1; step <= 60; step++) await pointer(canvas(), "pointermove", 300 + step * 3, 300 + Math.round(Math.sin(step / 4) * 30));
    await pointer(canvas(), "pointerup", 480, 300);
    await settle();
    expect(fixture.simplified).toHaveLength(1);
    const input = fixture.simplified[0]!;
    const saved = (writes()[0]![0] as { element: { points: number[] } }).element.points;
    expect(saved.length).toBeLessThanOrEqual(input.length);
    expect(saved.every(Number.isInteger)).toBe(true);
    expect(saved.length).toBeLessThanOrEqual(2_000);
  });

  it("tells the chat which whiteboard, page and items are open, and stops when it closes (AC-29)", async () => {
    await mount([sticky("a", 0), sticky("b", 300)]);
    expect(openPageFor(THREAD)).toEqual({ whiteboard: { boardId: "wb1", page: "p1", seq: 1 } });
    await key(canvas(), "Tab");
    expect(openPageFor(THREAD)).toEqual({ whiteboard: { boardId: "wb1", page: "p1", seq: 1, selected: ["a"] } });
    await act(async () => root.render(null));
    expect(openPageFor(THREAD)).toBeUndefined();
    expect(fixture.listeners.size).toBe(0);
  });
});
