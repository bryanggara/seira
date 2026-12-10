import { useEffect, useState, useSyncExternalStore } from "react";

import type { WhiteboardBox } from "../../../shared/whiteboard";
import { readSkin, SKIN_MODE, subscribeSkin } from "@/lib/skins";
import { msSinceCameraMove } from "./whiteboard-camera";

/** A page with more elements than this in view is drawn as one picture while it is panned. */
export const OVERVIEW_ELEMENTS = 400;
const WAIT_MS = 1_500;
const STILL_MS = 500;
const IDLE_TIMEOUT_MS = 1_000;
const BITMAP_MAX_SIDE = 4096;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Resolves once the camera has stood still for `STILL_MS`, or `false` when `alive` ends first. */
async function whenStill(alive: () => boolean): Promise<boolean> {
  for (;;) {
    if (!alive()) return false;
    const wait = STILL_MS - msSinceCameraMove();
    if (wait <= 0) return true;
    await sleep(wait);
  }
}

const idle = () => new Promise<void>((resolve) => {
  if (typeof requestIdleCallback === "function") requestIdleCallback(() => resolve(), { timeout: IDLE_TIMEOUT_MS });
  else setTimeout(resolve, 0);
});

/** Waits for an idle moment in which the camera is still, so the bitmap is never drawn during a pan or a zoom. */
async function whenIdleAndStill(alive: () => boolean): Promise<boolean> {
  for (;;) {
    if (!await whenStill(alive)) return false;
    await idle();
    if (msSinceCameraMove() >= STILL_MS) return alive();
  }
}

/** The picture of a large page, drawn once into a PNG, so that panning moves a bitmap and does not paint the SVG again each frame.
 * Falls back to the SVG address when the browser cannot make the bitmap, for example above a canvas size limit. */
export async function rasterize(image: HTMLImageElement, box: WhiteboardBox, svgUrl: string): Promise<string> {
  try {
    const longest = Math.max(window.innerWidth, window.innerHeight);
    const side = Math.min(BITMAP_MAX_SIDE, Math.ceil(longest * (window.devicePixelRatio || 1) * 2));
    const ratio = side / Math.max(box.w, box.h);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(box.w * ratio));
    canvas.height = Math.max(1, Math.round(box.h * ratio));
    const context = canvas.getContext("2d");
    if (!context) return svgUrl;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) return svgUrl;
    URL.revokeObjectURL(svgUrl);
    return URL.createObjectURL(blob);
  } catch {
    return svgUrl;
  }
}

export interface PageSnapshot {
  url: string;
  box: WhiteboardBox;
  seq: number;
  boardId: string;
  page: string;
  mode: "light" | "dark";
}

/** The server's picture of a large page, kept for the board, page, theme and `seq` it was made for. It loads after the page has been still for
 * a while, and only for a page with more than `OVERVIEW_ELEMENTS` elements. Nothing loads for a small page. */
export function useWhiteboardSnapshot(boardId: string, page: string, seq: number, count: number): PageSnapshot | null {
  const mode = useSyncExternalStore(subscribeSkin, () => SKIN_MODE[readSkin()], () => "dark" as const);
  const [snapshot, setSnapshot] = useState<PageSnapshot | null>(null);
  const wanted = count > OVERVIEW_ELEMENTS;

  useEffect(() => {
    if (!wanted || page === "") return;
    let alive = true;
    const timer = setTimeout(() => {
      const live = () => alive;
      void (async () => {
        if (!await whenStill(live)) return;
        const svg = await fetch(`/api/whiteboards/${encodeURIComponent(boardId)}/pages/${encodeURIComponent(page)}/svg?theme=${mode}`)
          .then((response) => (response.ok ? response.text() : Promise.reject(new Error("svg"))))
          .catch(() => null);
        const view = svg === null ? null : /<svg[^>]*\sviewBox="(-?[\d.]+) (-?[\d.]+) ([\d.]+) ([\d.]+)"/.exec(svg);
        if (svg === null || !view || !alive) return;
        const svgUrl = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        const image = new Image();
        image.src = svgUrl;
        await image.decode().catch(() => undefined);
        const box = { x: Number(view[1]), y: Number(view[2]), w: Number(view[3]), h: Number(view[4]) };
        const url = await whenIdleAndStill(live) ? await rasterize(image, box, svgUrl) : svgUrl;
        if (!alive) { URL.revokeObjectURL(url); return; }
        setSnapshot({ url, box, seq, boardId, page, mode });
      })();
    }, WAIT_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [boardId, page, seq, mode, wanted]);

  useEffect(() => () => { if (snapshot) URL.revokeObjectURL(snapshot.url); }, [snapshot]);

  const current = snapshot !== null && snapshot.seq === seq && snapshot.boardId === boardId && snapshot.page === page && snapshot.mode === mode;
  return wanted && current ? snapshot : null;
}
