import type { WhiteboardBox } from "../../../shared/whiteboard";
import type { View } from "@/lib/team-canvas";

export type { View };
export const MIN_SCALE = 0.1;
export const MAX_SCALE = 4;
export const ZOOM_STEP = 1.2;
export const FALLBACK_SIZE = { w: 800, h: 600 };

export const clampScale = (scale: number): number => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

export const worldBox = (view: View, w: number, h: number): WhiteboardBox => ({ x: -view.x / view.scale, y: -view.y / view.scale, w: w / view.scale, h: h / view.scale });

/** The view that shows all of `box` with room around it. It never zooms in past 100%. */
export function fitView(box: WhiteboardBox | null, w: number, h: number): View {
  if (!box || box.w <= 0 || box.h <= 0) return { x: w / 2, y: h / 2, scale: 1 };
  const scale = clampScale(Math.min(1, (w - 80) / box.w, (h - 80) / box.h));
  return { x: (w - box.w * scale) / 2 - box.x * scale, y: (h - box.h * scale) / 2 - box.y * scale, scale };
}

const cameras = new Map<string, View>();
let lastMove = -Infinity;

export const msSinceCameraMove = (): number => performance.now() - lastMove;

export const savedCamera = (key: string): View | undefined => cameras.get(key);

/** Forgets every saved camera, so a test starts from a fitted view. */
export function resetCamerasForTest(): void {
  cameras.clear();
  lastMove = -Infinity;
}

export function saveCamera(key: string, view: View): void {
  lastMove = performance.now();
  cameras.set(key, view);
  if (cameras.size > 40) cameras.delete(cameras.keys().next().value!);
}
