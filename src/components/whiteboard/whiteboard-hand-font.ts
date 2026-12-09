import { useEffect, useMemo } from "react";

import type { WhiteboardElement } from "../../../shared/whiteboard";
import fontUrl from "@/assets/fonts/caveat/Caveat-latin.woff2?url";

let loading: Promise<void> | null = null;

/** Loads the hand font one time. Nothing calls it until a page has a marker element. */
export function loadHandFont(): Promise<void> {
  if (loading) return loading;
  if (typeof FontFace === "undefined" || typeof document === "undefined" || !document.fonts) return Promise.resolve();
  const face = new FontFace("Caveat", `url(${fontUrl})`, { weight: "400 700", display: "swap" });
  loading = face.load().then((loaded) => { document.fonts.add(loaded); }, () => { loading = null; });
  return loading;
}

export function hasMarker(elements: ReadonlyMap<string, WhiteboardElement>): boolean {
  for (const el of elements.values()) if (el.style === "marker") return true;
  return false;
}

export function handFontBytes(): Promise<ArrayBuffer> {
  return fetch(fontUrl).then((response) => response.arrayBuffer());
}

export function useHandFont(elements: ReadonlyMap<string, WhiteboardElement>): void {
  const needed = useMemo(() => hasMarker(elements), [elements]);
  useEffect(() => { if (needed) void loadHandFont(); }, [needed]);
}
