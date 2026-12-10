// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WhiteboardElement } from "../../../shared/whiteboard";

const fixture = vi.hoisted(() => ({
  api: vi.fn(async (..._args: unknown[]) => ({}) as unknown),
  snapshot: null as null | { url: string; box: { x: number; y: number; w: number; h: number }; seq: number },
}));
vi.mock("@/state/api", async (importOriginal) => ({ ...await importOriginal<typeof import("@/state/api")>(), api: (...args: unknown[]) => fixture.api(...args) }));
vi.mock("@/lib/live-events", () => ({ listenLiveFrames: () => () => {} }));
vi.mock("@/state/store", () => ({ useStore: () => ({ state: { bots: [] }, dispatch: () => {} }) }));
vi.mock("./use-whiteboard-snapshot", async (importOriginal) => ({ ...await importOriginal<typeof import("./use-whiteboard-snapshot")>(), useWhiteboardSnapshot: () => fixture.snapshot }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { WhiteboardPane } = await import("./WhiteboardPane");
const { resetWhiteboardsForTest } = await import("@/state/whiteboards");
const { resetCamerasForTest } = await import("./whiteboard-camera");

const by = { kind: "person" as const, id: "ana" };
const grid = (count: number): WhiteboardElement[] => Array.from({ length: count }, (_, i) =>
  ({ id: `e${i}`, page: "p1", z: `V${String(i).padStart(5, "0")}`, rev: 1, by, updatedAt: 1, type: "sticky", x: (i % 25) * 240, y: Math.floor(i / 25) * 200, w: 200, h: 160, text: `n${i}`, color: "yellow" }) as WhiteboardElement);

let host: HTMLDivElement;
let root: Root;
const canvas = () => host.querySelector<HTMLElement>("[data-wb-canvas]")!;
const world = () => host.querySelector<HTMLElement>("[data-wb-world]")!;
const drawn = () => host.querySelectorAll("[data-wb-id]").length;
const pause = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const wheel = (deltaX: number) => canvas().dispatchEvent(new WheelEvent("wheel", { deltaX, deltaY: 0, bubbles: true, cancelable: true }));

async function mount(elements: WhiteboardElement[]) {
  fixture.api.mockImplementation(async (path: unknown) => {
    const url = String(path);
    if (url.startsWith("/api/whiteboards/wb1/changes")) return { seq: 1, elements: [], removed: [] };
    return { id: "wb1", threadId: "t1", title: "Plan", pages: [{ id: "p1", name: "Page 1", at: 0 }], seq: 1, elementCount: elements.length, createdBy: by, createdAt: 1, updatedAt: 1, page: "p1", elements, claims: [] };
  });
  await act(async () => root.render(createElement(WhiteboardPane, { threadId: "t1", boardId: "wb1", canWrite: true, onClose: () => {} })));
  await vi.waitFor(() => expect(canvas()).not.toBeNull());
  await pause(20);
}

beforeEach(() => {
  fixture.snapshot = null;
  resetCamerasForTest();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 6100, bottom: 4100, width: 6100, height: 4100, toJSON: () => ({}) });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await act(async () => root.unmount());
  resetWhiteboardsForTest();
  host.remove();
});

describe("a large page that is zoomed out", () => {
  it("stays one picture of the page while more than 400 elements are in view, and draws the elements again when the view holds fewer", async () => {
    fixture.snapshot = { url: "blob:page", box: { x: -32, y: -32, w: 6064, h: 1664 }, seq: 1 };
    await mount(grid(500));
    await vi.waitFor(() => expect(host.querySelector("[data-wb-overview]")).not.toBeNull());
    const picture = host.querySelector<HTMLImageElement>("[data-wb-overview]")!;
    expect(picture.getAttribute("src")).toBe("blob:page");
    expect([picture.style.left, picture.style.top, picture.style.width, picture.style.height]).toEqual(["-32px", "-32px", "6064px", "1664px"]);
    expect(drawn()).toBe(0);
    expect(world().style.willChange).toBe("transform");
    await act(async () => { wheel(30); });
    await pause(300);
    expect(host.querySelector("[data-wb-overview]")).not.toBeNull();
    expect(drawn()).toBe(0);
    for (let i = 0; i < 12; i += 1) {
      await act(async () => { canvas().dispatchEvent(new WheelEvent("wheel", { deltaY: -400, ctrlKey: true, clientX: 3000, clientY: 2000, bubbles: true, cancelable: true })); });
      await pause(20);
    }
    await vi.waitFor(() => expect(host.querySelector("[data-wb-overview]")).toBeNull());
    expect(world().style.willChange).toBe("");
    expect(drawn()).toBeLessThan(400);
  });

  it("draws the elements when no picture is ready", async () => {
    await mount(grid(500));
    await act(async () => { wheel(30); });
    await pause(40);
    expect(host.querySelector("[data-wb-overview]")).toBeNull();
    await vi.waitFor(() => expect(drawn()).toBeGreaterThan(400));
  });

  it("joins the wheel moves of one frame into one view change", async () => {
    await mount(grid(20));
    const before = world().style.transform;
    const frames = vi.spyOn(window, "requestAnimationFrame");
    for (let i = 0; i < 20; i += 1) wheel(10);
    expect(world().style.transform).toBe(before);
    expect(frames).toHaveBeenCalledTimes(1);
    await pause(40);
    const [x0] = /translate\((-?[\d.]+)px/.exec(before)!.slice(1).map(Number);
    const [x1] = /translate\((-?[\d.]+)px/.exec(world().style.transform)!.slice(1).map(Number);
    expect(x0! - x1!).toBeCloseTo(200, 5);
    frames.mockRestore();
  });
});
