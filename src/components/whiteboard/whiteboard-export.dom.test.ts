// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { WhiteboardElement } from "../../../shared/whiteboard";
import { copyElements, copyImage, exportName, inlinePictures, localSvg, savePng, saveSvg } from "./whiteboard-export";

const by = { kind: "person", id: "you" } as const;
const sticky = (id: string, x: number): WhiteboardElement => ({ id, page: "p1", z: id, rev: 1, by, updatedAt: 1, type: "sticky", x, y: 0, w: 100, h: 80, text: id, color: "yellow" });
const arrow = (id: string, from: string, to: string): WhiteboardElement => ({ id, page: "p1", z: id, rev: 1, by, updatedAt: 1, type: "arrow", from: { id: from }, to: { id: to } });
const map = (...els: WhiteboardElement[]) => new Map(els.map((el) => [el.id, el] as const));

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200" width="400" height="200"><rect width="400" height="200"/></svg>';
let downloads: Array<{ name: string; type: string }> = [];
let drawn: Array<{ w: number; h: number }> = [];

beforeEach(() => {
  downloads = []; drawn = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (String(url).includes("/svg")) return new Response(SVG, { status: 200 });
    if (String(url).startsWith("/api/attachments/")) return new Response(new Blob(["png"], { type: "image/png" }), { status: 200 });
    return new Response("", { status: 404 });
  }));
  vi.stubGlobal("Image", class { src = ""; decode() { return Promise.resolve(); } });
  HTMLCanvasElement.prototype.getContext = (() => ({ drawImage: () => { drawn.push({ w: 0, h: 0 }); } })) as never;
  HTMLCanvasElement.prototype.toBlob = function toBlob(this: HTMLCanvasElement, callback: BlobCallback) {
    drawn[drawn.length - 1] = { w: this.width, h: this.height };
    callback(new Blob(["png"], { type: "image/png" }));
  } as never;
  URL.createObjectURL = vi.fn(() => "blob:x");
  HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) { downloads.push({ name: this.download, type: this.href }); };
});
afterEach(() => vi.unstubAllGlobals());

describe("whiteboard export", () => {
  it("names the file after the title with no character a file system refuses", () => {
    expect(exportName('Q4 plan: "draft"/v2', "png")).toBe("Q4 plan draft v2.png");
    expect(exportName("   ", "svg")).toBe("whiteboard.svg");
  });

  it("saves the page as SVG from the server picture (AC-38)", async () => {
    await saveSvg("wb1", "p1", "dark", "Plan");
    expect(fetch).toHaveBeenCalledWith("/api/whiteboards/wb1/pages/p1/svg?theme=dark");
    expect(downloads).toEqual([{ name: "Plan.svg", type: "blob:x" }]);
  });

  it("saves the page as PNG at twice its size (AC-38)", async () => {
    await savePng("wb1", "p1", "light", "Plan");
    expect(downloads[0]!.name).toBe("Plan.png");
    expect(drawn).toEqual([{ w: 800, h: 400 }]);
  });

  it("keeps a very large page inside 4096 pixels", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response('<svg width="9000" height="3000"></svg>', { status: 200 })));
    await savePng("wb1", "p1", "light", "Big");
    expect(drawn[0]).toEqual({ w: 4096, h: 1365 });
  });

  it("copies the selection with the arrows between selected elements, or the page when nothing is selected", () => {
    const all = map(sticky("a", 0), sticky("b", 200), sticky("c", 400), arrow("ab", "a", "b"), arrow("bc", "b", "c"));
    expect(copyElements(all, ["a", "b"]).map((el) => el.id).sort()).toEqual(["a", "ab", "b"]);
    expect(copyElements(all, []).map((el) => el.id)).toHaveLength(5);
    expect(localSvg(copyElements(all, ["a"]), "light")).not.toContain(">b<");
  });

  it("puts a PNG on the clipboard (AC-38)", async () => {
    const written: Array<Record<string, Promise<Blob>>> = [];
    vi.stubGlobal("ClipboardItem", class { constructor(public items: Record<string, Promise<Blob>>) { written.push(items); } });
    Object.defineProperty(navigator, "clipboard", { value: { write: async (items: Array<{ items: Record<string, Promise<Blob>> }>) => { await items[0]!.items["image/png"]; } }, configurable: true });
    await copyImage(SVG);
    expect(written).toHaveLength(1);
    expect(Object.keys(written[0]!)).toEqual(["image/png"]);
    expect((await written[0]!["image/png"]!).type).toBe("image/png");
  });

  it("says it failed when the clipboard cannot take an image", async () => {
    vi.stubGlobal("ClipboardItem", undefined);
    await expect(copyImage(SVG)).rejects.toThrow();
  });

  it("puts an uploaded picture into the SVG as data, so the PNG shows it", async () => {
    const out = await inlinePictures('<svg><image href="/api/attachments/pic.png"/></svg>');
    expect(out).toMatch(/href="data:image\/png;base64,/);
    expect(out).not.toContain("/api/attachments");
  });
});
