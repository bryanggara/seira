import { elementBounds, SpatialGrid } from "../../../shared/whiteboard-geometry";
import type { WhiteboardPoint } from "../../../shared/whiteboard-geometry";
import { keysBetween } from "../../../shared/whiteboard-order";
import { randomUuid } from "@/lib/random-uuid";
import type {
  WhiteboardBox, WhiteboardBrand, WhiteboardElement, WhiteboardElementInput, WhiteboardFillColor, WhiteboardInkColor, WhiteboardSide,
} from "../../../shared/whiteboard";

export type ToolId = "select" | "hand" | "sticky" | "shape" | "arrow" | "text" | "pen" | "frame" | "image" | "eraser";
export type ElementMap = ReadonlyMap<string, WhiteboardElement>;

export const MIN_SIZE = 24;
export const PEN_WIDTH = 4;
export const KEY_STEP = 8;
export const KEY_STEP_FAR = 40;

const HEX = /^#[0-9a-fA-F]{6}$/;

export function newElementId(): string {
  return `e${randomUuid().replaceAll("-", "").slice(0, 14)}`;
}

export function byZ(a: WhiteboardElement, b: WhiteboardElement): number {
  return a.z < b.z ? -1 : a.z > b.z ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Keys that put `count` new elements above everything on the page. */
export function topKeys(elements: ElementMap, count: number): string[] {
  let top: string | null = null;
  for (const el of elements.values()) if (el.z !== "" && (top === null || el.z > top)) top = el.z;
  return keysBetween(top, null, count);
}

export function brandHex(color: string, brand: WhiteboardBrand | undefined): string | null {
  const value = brand?.colors[color.slice(6) as keyof WhiteboardBrand["colors"]];
  return value !== undefined && HEX.test(value) ? value.toLowerCase() : null;
}

/** A palette name as a CSS colour. A brand colour the board lacks falls back to white. */
export function fillCss(color: WhiteboardFillColor | undefined, brand?: WhiteboardBrand): string {
  const key = color ?? "white";
  if (key.startsWith("brand:")) return brandHex(key, brand) ?? "var(--wb-fill-white)";
  return `var(--wb-fill-${key})`;
}

export function inkCss(color: WhiteboardInkColor | undefined, brand?: WhiteboardBrand): string {
  const key = color ?? "ink";
  if (key.startsWith("brand:")) return brandHex(key, brand) ?? "var(--wb-ink-ink)";
  return `var(--wb-ink-${key})`;
}

export function boxContains(outer: WhiteboardBox, inner: WhiteboardBox): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;
}

export function unionBox(boxes: readonly WhiteboardBox[]): WhiteboardBox | null {
  if (boxes.length === 0) return null;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
}

export function normalBox(a: WhiteboardPoint, b: WhiteboardPoint): WhiteboardBox {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

/** The place of each element, with the room an elbow arrow may use. */
export function elementBoxes(elements: ElementMap): Map<string, WhiteboardBox> {
  const boxes = new Map<string, WhiteboardBox>();
  for (const el of elements.values()) {
    const box = elementBounds(el, elements as Map<string, WhiteboardElement>);
    boxes.set(el.id, el.type === "arrow" ? { x: box.x - 24, y: box.y - 24, w: box.w + 48, h: box.h + 48 } : box);
  }
  return boxes;
}

export function buildGrid(boxes: ReadonlyMap<string, WhiteboardBox>): SpatialGrid {
  const grid = new SpatialGrid();
  for (const [id, box] of boxes) grid.insert(id, box);
  return grid;
}

export const MOUNT_EXTRA = 200;

/** The elements to draw: every one that touches `view`, then the nearest of those just outside it, at most
 * `MOUNT_EXTRA` of them. `region` is the area inside which moving the view cannot show an element that is not drawn. */
export function mountedIds(
  grid: SpatialGrid, boxes: ReadonlyMap<string, WhiteboardBox>, view: WhiteboardBox, pinned: readonly string[],
): { ids: string[]; region: WhiteboardBox } {
  const inside = grid.query(view);
  const margin = { x: view.x - view.w * 0.25, y: view.y - view.h * 0.25, w: view.w * 1.5, h: view.h * 1.5 };
  const near = grid.query(margin);
  const cx = view.x + view.w / 2;
  const cy = view.y + view.h / 2;
  const distance = (id: string) => {
    const box = boxes.get(id)!;
    return Math.hypot(box.x + box.w / 2 - cx, box.y + box.h / 2 - cy);
  };
  const extras = [...near].filter((id) => !inside.has(id)).sort((a, b) => distance(a) - distance(b));
  const cut = extras.length > MOUNT_EXTRA;
  const ids = new Set<string>([...inside, ...extras.slice(0, MOUNT_EXTRA), ...pinned]);
  return { ids: [...ids], region: cut ? view : margin };
}

export type CreateTool = "sticky" | "shape" | "text" | "frame";

const DEFAULT_SIZE: Record<CreateTool, { w: number; h: number }> = {
  sticky: { w: 200, h: 160 }, shape: { w: 180, h: 100 }, text: { w: 240, h: 0 }, frame: { w: 480, h: 320 },
};

export function isCreateTool(tool: ToolId): tool is CreateTool {
  return tool === "sticky" || tool === "shape" || tool === "text" || tool === "frame";
}

/** The element a create tool makes. `box` is the area the person dragged; without it the element is centred on `at`. */
export function newElement(tool: CreateTool, at: WhiteboardPoint, box?: WhiteboardBox): WhiteboardElementInput {
  const size = DEFAULT_SIZE[tool];
  const w = box && box.w >= MIN_SIZE ? Math.round(box.w) : size.w;
  const h = box && box.h >= MIN_SIZE ? Math.round(box.h) : size.h;
  const x = Math.round(box && box.w >= MIN_SIZE && box.h >= MIN_SIZE ? box.x : at.x - w / 2);
  const y = Math.round(box && box.w >= MIN_SIZE && box.h >= MIN_SIZE ? box.y : tool === "text" ? at.y : at.y - h / 2);
  switch (tool) {
    case "sticky": return { type: "sticky", x, y, w, h, text: "", color: "yellow" };
    case "shape": return { type: "shape", kind: "rounded", x, y, w, h, text: "", fill: "white" };
    case "text": return { type: "text", x: Math.round(box && box.w >= MIN_SIZE ? box.x : at.x - w / 2), y, w, text: "", size: "m" };
    case "frame": return { type: "frame", x, y, w, h, title: "" };
  }
}

export type TextField = "text" | "title";

/** The text a person can type into: the field that holds it, or null for an element with no text of its own. */
export function textField(el: WhiteboardElement): TextField | null {
  if (el.type === "sticky" || el.type === "shape" || el.type === "text") return "text";
  return el.type === "frame" ? "title" : null;
}

export function textOfElement(el: WhiteboardElement): string {
  const field = textField(el);
  if (field === null) return "";
  return (el as unknown as Record<string, string | undefined>)[field] ?? "";
}

/** An element an arrow can start or end on. */
export function connectable(el: WhiteboardElement): boolean {
  return el.type !== "arrow" && el.type !== "stroke";
}

/** The topmost element at a point, ignoring arrows and strokes. A frame counts only when nothing else is there. */
export function hitAt(
  grid: SpatialGrid, elements: ElementMap, boxes: ReadonlyMap<string, WhiteboardBox>, at: WhiteboardPoint, skip?: ReadonlySet<string>,
): WhiteboardElement | undefined {
  const found = [...grid.query({ x: at.x, y: at.y, w: 0, h: 0 })]
    .flatMap((id) => {
      const el = elements.get(id);
      const box = boxes.get(id);
      return el && box && connectable(el) && !skip?.has(id) && at.x >= box.x && at.x <= box.x + box.w && at.y >= box.y && at.y <= box.y + box.h ? [el] : [];
    })
    .sort(byZ);
  for (let i = found.length - 1; i >= 0; i -= 1) if (found[i]!.type !== "frame") return found[i];
  return found.at(-1);
}

const SIDES: readonly WhiteboardSide[] = ["top", "right", "bottom", "left"];
export const isSide = (value: string): value is WhiteboardSide => (SIDES as readonly string[]).includes(value);

/** The ids of the arrows that start or end on one of `ids`. */
export function arrowsOn(elements: ElementMap, ids: ReadonlySet<string>): string[] {
  const found: string[] = [];
  for (const el of elements.values()) {
    if (el.type !== "arrow") continue;
    const ends = [el.from, el.to];
    if (ends.some((end) => "id" in end && ids.has(end.id))) found.push(el.id);
  }
  return found;
}

export function svgDataUrl(svg: string): string {
  const bytes = new TextEncoder().encode(svg);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/svg+xml;base64,${btoa(binary)}`;
}

const ATTACHMENT_NAME = /^[A-Za-z0-9._-]{1,200}$/;

/** An element comes from the server and can come from a bot, so a name that is not a plain file name gives null. */
export function attachmentUrl(attachment: string): string | null {
  if (!ATTACHMENT_NAME.test(attachment) || attachment.includes("..")) return null;
  return `/api/attachments/${encodeURIComponent(attachment)}`;
}
