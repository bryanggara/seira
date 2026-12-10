// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applySkin, readSkin, SKIN_MODE } from "@/lib/skins";
import { resetCamerasForTest, saveCamera } from "./whiteboard-camera";
import { OVERVIEW_ELEMENTS, useWhiteboardSnapshot, type PageSnapshot } from "./use-whiteboard-snapshot";

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-32 -48 640 480" width="640" height="480"></svg>';
let latest: PageSnapshot | null = null;
let target = { boardId: "wb1", page: "p1" };
function Probe({ seq, count }: { seq: number; count: number }) {
  latest = useWhiteboardSnapshot(target.boardId, target.page, seq, count);
  return null;
}
let root: Root;
let host: HTMLDivElement;
const fetchMock = vi.fn();
const render = (seq: number, count: number) => act(async () => { root.render(createElement(Probe, { seq, count })); });
const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  latest = null;
  target = { boardId: "wb1", page: "p1" };
  applySkin("midnight");
  resetCamerasForTest();
  vi.stubGlobal("requestIdleCallback", undefined);
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response(SVG, { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("Image", class { src = ""; decode() { return Promise.resolve(); } });
  URL.createObjectURL = vi.fn(() => "blob:svg");
  URL.revokeObjectURL = vi.fn();
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the picture of a large page", () => {
  it("loads nothing for a page of 400 elements or fewer", async () => {
    await render(1, OVERVIEW_ELEMENTS);
    await later(5_000);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(latest).toBeNull();
  });

  it("loads the picture for the current seq once the page has been still for a while, and reads its place from the viewBox", async () => {
    await render(7, 401);
    await later(1_000);
    expect(fetchMock).not.toHaveBeenCalled();
    await later(1_000);
    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/^\/api\/whiteboards\/wb1\/pages\/p1\/svg\?theme=(dark|light)$/);
    expect(latest).toEqual({ url: "blob:svg", box: { x: -32, y: -48, w: 640, h: 480 }, seq: 7, boardId: "wb1", page: "p1", mode: SKIN_MODE[readSkin()] });
  });

  it("gives no picture once the seq has moved on, and asks for a new one after the page is still again", async () => {
    await render(7, 401);
    await later(2_000);
    expect(latest?.seq).toBe(7);
    await render(8, 401);
    expect(latest).toBeNull();
    await later(2_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(latest?.seq).toBe(8);
  });

  it("gives no picture at once when the page changes with the same seq, and loads the new page after it is still", async () => {
    await render(7, 401);
    await later(2_000);
    expect(latest?.page).toBe("p1");
    target = { boardId: "wb1", page: "p2" };
    await render(7, 401);
    expect(latest).toBeNull();
    await later(2_000);
    expect(String(fetchMock.mock.calls.at(-1)![0])).toContain("/pages/p2/svg");
    expect(latest).toMatchObject({ page: "p2", seq: 7 });
  });

  it("gives no picture at once when the theme changes with the same seq", async () => {
    await render(7, 401);
    await later(2_000);
    expect(latest?.mode).toBe("dark");
    await act(async () => { applySkin("daylight"); });
    expect(latest).toBeNull();
    await later(2_000);
    expect(String(fetchMock.mock.calls.at(-1)![0])).toContain("theme=light");
    expect(latest).toMatchObject({ mode: "light", seq: 7 });
  });

  it("gives no picture at once when the board changes with the same seq and page", async () => {
    await render(7, 401);
    await later(2_000);
    expect(latest?.boardId).toBe("wb1");
    target = { boardId: "wb2", page: "p1" };
    await render(7, 401);
    expect(latest).toBeNull();
    await later(2_000);
    expect(String(fetchMock.mock.calls.at(-1)![0])).toContain("/wb2/pages/");
    expect(latest).toMatchObject({ boardId: "wb2", seq: 7 });
  });

  it("makes no request when the page changes again before the wait is over", async () => {
    await render(7, 401);
    await later(1_000);
    await render(8, 401);
    await later(1_000);
    expect(fetchMock).not.toHaveBeenCalled();
    await later(1_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("waits for the camera to be still for half a second before it asks for the picture, and again after every move", async () => {
    await render(7, 401);
    await later(1_400);
    saveCamera("wb1:p1", { x: 1, y: 1, scale: 1 });
    await later(400);
    expect(fetchMock).not.toHaveBeenCalled();
    saveCamera("wb1:p1", { x: 2, y: 2, scale: 1 });
    await later(400);
    expect(fetchMock).not.toHaveBeenCalled();
    await later(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("draws the bitmap in an idle moment with a timeout of one second, and not while the camera moves", async () => {
    const idleCallbacks: Array<() => void> = [];
    const requestIdle = vi.fn((callback: () => void) => { idleCallbacks.push(callback); return 1; });
    vi.stubGlobal("requestIdleCallback", requestIdle);
    await render(7, 401);
    await later(2_000);
    expect(requestIdle).toHaveBeenCalledWith(expect.any(Function), { timeout: 1_000 });
    saveCamera("wb1:p1", { x: 3, y: 3, scale: 1 });
    await act(async () => { idleCallbacks.shift()!(); });
    await later(100);
    expect(latest).toBeNull();
    await later(600);
    await act(async () => { idleCallbacks.shift()!(); });
    await later(10);
    expect(latest?.seq).toBe(7);
  });

  describe("as a bitmap", () => {
    const canvases: Array<{ width: number; height: number }> = [];
    const drawImage = vi.fn();
    beforeEach(() => {
      canvases.length = 0;
      drawImage.mockReset();
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
        canvases.push(this);
        return { drawImage, imageSmoothingQuality: "low" } as unknown as CanvasRenderingContext2D;
      });
      vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => done(new Blob(["png"], { type: "image/png" })));
    });
    afterEach(() => vi.restoreAllMocks());

    it("draws the svg once into a PNG sized to twice the window, and gives that address instead of the svg", async () => {
      vi.mocked(URL.createObjectURL).mockReturnValueOnce("blob:svg").mockReturnValueOnce("blob:png");
      await render(7, 401);
      await later(2_000);
      expect(drawImage).toHaveBeenCalledTimes(1);
      const side = Math.min(4096, Math.ceil(Math.max(window.innerWidth, window.innerHeight) * (window.devicePixelRatio || 1) * 2));
      expect(canvases[0]).toMatchObject({ width: side, height: Math.round(480 * (side / 640)) });
      expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:svg");
      expect(latest).toEqual({ url: "blob:png", box: { x: -32, y: -48, w: 640, h: 480 }, seq: 7, boardId: "wb1", page: "p1", mode: SKIN_MODE[readSkin()] });
    });

    it("keeps the svg address when the bitmap cannot be drawn", async () => {
      drawImage.mockImplementation(() => { throw new Error("size"); });
      await render(7, 401);
      await later(2_000);
      expect(latest?.url).toBe("blob:svg");
      expect(URL.revokeObjectURL).not.toHaveBeenCalledWith("blob:svg");
    });
  });
});
