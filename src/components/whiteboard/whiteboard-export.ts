import { renderBoardSvg } from "../../../shared/whiteboard-render";
import type { WhiteboardTheme } from "../../../shared/whiteboard-palette";
import type { WhiteboardBrand, WhiteboardElement } from "../../../shared/whiteboard";
import { attachmentUrl, svgDataUrl } from "./whiteboard-model";

const SCALE = 2;
const MAX_SIDE = 4096;
const ATTACHED = /href="(\/api\/attachments\/[^"]+)"/g;

export type ExportKind = "png" | "svg";

/** A file name that every system accepts, from the title of the whiteboard. */
export function exportName(title: string, kind: ExportKind): string {
  const base = Array.from(title, (ch) => (ch.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(ch) ? " " : ch)).join("").replace(/\s+/g, " ").trim().slice(0, 80);
  return `${base === "" ? "whiteboard" : base}.${kind}`;
}

/** The server's picture of one page. */
export async function fetchPageSvg(boardId: string, page: string, theme: WhiteboardTheme): Promise<string> {
  const response = await fetch(`/api/whiteboards/${encodeURIComponent(boardId)}/pages/${encodeURIComponent(page)}/svg?theme=${theme}`);
  if (!response.ok) throw new Error("page svg");
  return response.text();
}

/** The elements to draw for Copy as image: the selection with the arrows that run between selected elements, or the
 * whole page when nothing is selected. */
export function copyElements(elements: ReadonlyMap<string, WhiteboardElement>, selected: readonly string[]): WhiteboardElement[] {
  if (selected.length === 0) return [...elements.values()];
  const chosen = new Set(selected);
  const between = (el: WhiteboardElement) => {
    if (el.type !== "arrow") return false;
    const ends = [el.from, el.to].flatMap((end) => ("id" in end ? [end.id] : []));
    return ends.length > 0 && ends.every((id) => chosen.has(id));
  };
  return [...elements.values()].filter((el) => chosen.has(el.id) || between(el));
}

export function localSvg(elements: readonly WhiteboardElement[], theme: WhiteboardTheme, brand?: WhiteboardBrand): string {
  return renderBoardSvg([...elements], { theme, ...(brand ? { brand } : {}), imageUrl: attachmentUrl });
}

async function asDataUrl(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error("picture");
  const blob = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** A picture inside an SVG that is drawn as an image cannot load a file by address, so each one goes in as data. */
export async function inlinePictures(svg: string): Promise<string> {
  const urls = [...new Set([...svg.matchAll(ATTACHED)].map((match) => match[1]!))];
  let out = svg;
  for (const url of urls) {
    let data = "";
    try { data = await asDataUrl(url); } catch { /* the picture stays out; the rest still exports */ }
    out = out.split(`href="${url}"`).join(data === "" ? 'href=""' : `href="${data}"`);
  }
  return out;
}

function sizeOf(svg: string): { w: number; h: number } {
  const w = Number(/<svg[^>]*\swidth="([\d.]+)"/.exec(svg)?.[1]);
  const h = Number(/<svg[^>]*\sheight="([\d.]+)"/.exec(svg)?.[1]);
  return { w: Number.isFinite(w) && w > 0 ? w : 800, h: Number.isFinite(h) && h > 0 ? h : 600 };
}

export async function svgToPng(svg: string): Promise<Blob> {
  const ready = await inlinePictures(svg);
  const { w, h } = sizeOf(ready);
  const scale = Math.min(SCALE, MAX_SIDE / Math.max(w, h));
  const image = new Image();
  image.src = svgDataUrl(ready);
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("canvas");
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("png"))), "image/png"));
}

export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function saveSvg(boardId: string, page: string, theme: WhiteboardTheme, title: string): Promise<void> {
  const svg = await fetchPageSvg(boardId, page, theme);
  saveBlob(new Blob([svg], { type: "image/svg+xml" }), exportName(title, "svg"));
}

export async function savePng(boardId: string, page: string, theme: WhiteboardTheme, title: string): Promise<void> {
  saveBlob(await svgToPng(await fetchPageSvg(boardId, page, theme)), exportName(title, "png"));
}

/** Puts a PNG on the clipboard. The picture is made while the clipboard waits for it, so the press still counts as a click. */
export async function copyImage(svg: string): Promise<void> {
  if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) throw new Error("clipboard");
  await navigator.clipboard.write([new ClipboardItem({ "image/png": svgToPng(svg) })]);
}
