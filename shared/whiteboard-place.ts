import { boxesOverlap, elementBounds, pageIndex, SpatialGrid } from "./whiteboard-geometry.ts";
import type { WhiteboardBox, WhiteboardElement, WhiteboardLayout, WhiteboardNear } from "./whiteboard.ts";

export interface PlaceRequest { index: number; w: number; h: number; x?: number; y?: number; near?: WhiteboardNear }
export type PlaceResult =
  | { ok: true; positions: Map<number, { x: number; y: number }> }
  | { ok: false; index: number; message: string };

const DEFAULT_GAP = 48;
const MAX_STEPS = 10_000;

interface Obstacles { grid: SpatialGrid; boxes: Map<string, WhiteboardBox>; next: number }

function addObstacle(obstacles: Obstacles, box: WhiteboardBox): void {
  const id = `o${obstacles.next++}`;
  obstacles.boxes.set(id, box);
  obstacles.grid.insert(id, box);
}

function collisions(obstacles: Obstacles, box: WhiteboardBox): WhiteboardBox[] {
  const hits: WhiteboardBox[] = [];
  for (const id of obstacles.grid.query(box)) {
    const other = obstacles.boxes.get(id)!;
    if (boxesOverlap(box, other)) hits.push(other);
  }
  return hits;
}

function startObstacles(page: readonly WhiteboardElement[]): { obstacles: Obstacles; content: WhiteboardBox | null } {
  const byId = pageIndex(page);
  const obstacles: Obstacles = { grid: new SpatialGrid(), boxes: new Map(), next: 0 };
  let content: WhiteboardBox | null = null;
  for (const el of page) {
    if (el.type === "arrow") continue;
    const box = elementBounds(el, byId);
    content = content ? union(content, box) : box;
    if (el.type !== "frame") addObstacle(obstacles, box);
  }
  return { obstacles, content };
}

function union(a: WhiteboardBox, b: WhiteboardBox): WhiteboardBox {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

function besideTarget(target: WhiteboardBox, near: WhiteboardNear, size: { w: number; h: number }): { x: number; y: number } {
  const gap = near.gap ?? DEFAULT_GAP;
  switch (near.side) {
    case "right": return { x: target.x + target.w + gap, y: target.y + target.h / 2 - size.h / 2 };
    case "left": return { x: target.x - gap - size.w, y: target.y + target.h / 2 - size.h / 2 };
    case "bottom": return { x: target.x + target.w / 2 - size.w / 2, y: target.y + target.h + gap };
    case "top": return { x: target.x + target.w / 2 - size.w / 2, y: target.y - gap - size.h };
  }
}

function pushOut(obstacles: Obstacles, box: WhiteboardBox, side: WhiteboardNear["side"], gap: number): WhiteboardBox | null {
  let current = box;
  for (let step = 0; step < MAX_STEPS; step += 1) {
    const hits = collisions(obstacles, current);
    if (hits.length === 0) return current;
    switch (side) {
      case "right": current = { ...current, x: Math.max(...hits.map((h) => h.x + h.w)) + gap }; break;
      case "left": current = { ...current, x: Math.min(...hits.map((h) => h.x)) - gap - current.w }; break;
      case "bottom": current = { ...current, y: Math.max(...hits.map((h) => h.y + h.h)) + gap }; break;
      case "top": current = { ...current, y: Math.min(...hits.map((h) => h.y)) - gap - current.h }; break;
    }
  }
  return null;
}

function arrange(sizes: Array<{ w: number; h: number }>, layout: WhiteboardLayout, gap: number): { offsets: Array<{ x: number; y: number }>; w: number; h: number } {
  if (layout.kind === "row" || layout.kind === "column") {
    const row = layout.kind === "row";
    const cross = Math.max(...sizes.map((s) => (row ? s.h : s.w)));
    let at = 0;
    const offsets = sizes.map((s) => {
      const main = row ? s.w : s.h;
      const side = ((row ? s.h : s.w) - cross) / -2;
      const offset = row ? { x: at, y: side } : { x: side, y: at };
      at += main + gap;
      return offset;
    });
    const total = at - gap;
    return { offsets, w: row ? total : cross, h: row ? cross : total };
  }
  const wanted = layout.columns !== undefined && Number.isFinite(layout.columns) ? Math.floor(layout.columns) : Math.ceil(Math.sqrt(sizes.length));
  const columns = Math.min(sizes.length, Math.max(1, wanted));
  const rows = Math.ceil(sizes.length / columns);
  const colW = Array.from({ length: columns }, () => 0);
  const rowH = Array.from({ length: rows }, () => 0);
  sizes.forEach((s, i) => {
    colW[i % columns] = Math.max(colW[i % columns]!, s.w);
    rowH[Math.floor(i / columns)] = Math.max(rowH[Math.floor(i / columns)]!, s.h);
  });
  const prefix = (sizes: number[]) => {
    let at = 0;
    return sizes.map((size) => { const start = at; at += size + gap; return start; });
  };
  const colX = prefix(colW);
  const rowY = prefix(rowH);
  const offsets = sizes.map((_, i) => ({ x: colX[i % columns]!, y: rowY[Math.floor(i / columns)]! }));
  return {
    offsets,
    w: colW.reduce((sum, w) => sum + w, 0) + gap * (columns - 1),
    h: rowH.reduce((sum, h) => sum + h, 0) + gap * (rows - 1),
  };
}

/** Where each added element goes. An element with `x` and `y` stays there. One with `near` goes beside its target. The
 * rest follow `layout` in index order, and the group moves down until it overlaps nothing. No two placed elements
 * of one call overlap, unless the caller gave both an explicit position. */
export function placeElements(page: WhiteboardElement[], adds: PlaceRequest[], layout?: WhiteboardLayout): PlaceResult {
  const byId = pageIndex(page);
  const { obstacles, content } = startObstacles(page);
  const positions = new Map<number, { x: number; y: number }>();
  const grouped: PlaceRequest[] = [];

  for (const add of adds) {
    if (add.x !== undefined && add.y !== undefined) {
      positions.set(add.index, { x: add.x, y: add.y });
      addObstacle(obstacles, { x: add.x, y: add.y, w: add.w, h: add.h });
    }
  }

  for (const add of adds) {
    if (positions.has(add.index)) continue;
    if (!add.near) { grouped.push(add); continue; }
    const target = byId.get(add.near.id);
    if (!target || target.type === "arrow") return { ok: false, index: add.index, message: `Element ${add.near.id} does not exist on this page.` };
    const size = { w: add.w, h: add.h };
    const spot = besideTarget(elementBounds(target, byId), add.near, size);
    const placed = pushOut(obstacles, { ...spot, ...size }, add.near.side, add.near.gap ?? DEFAULT_GAP);
    if (!placed) return { ok: false, index: add.index, message: "There is no free place beside that element." };
    positions.set(add.index, { x: placed.x, y: placed.y });
    addObstacle(obstacles, placed);
  }

  if (grouped.length === 0) return { ok: true, positions };

  const kind = layout ?? { kind: "column" as const };
  const gap = kind.gap ?? DEFAULT_GAP;
  grouped.sort((a, b) => a.index - b.index);
  const arranged = arrange(grouped, kind, gap);
  const first = grouped[0]!;
  let origin: { x: number; y: number };
  if (kind.at) {
    origin = { x: kind.at.x, y: kind.at.y };
  } else if (kind.near) {
    const target = byId.get(kind.near.id);
    if (!target || target.type === "arrow") return { ok: false, index: first.index, message: `Element ${kind.near.id} does not exist on this page.` };
    origin = besideTarget(elementBounds(target, byId), kind.near, arranged);
  } else {
    origin = content ? { x: content.x + content.w + gap, y: content.y } : { x: 0, y: 0 };
  }

  let dy = 0;
  for (let step = 0; ; step += 1) {
    let need = 0;
    for (let i = 0; i < grouped.length; i += 1) {
      const add = grouped[i]!;
      const box = { x: origin.x + arranged.offsets[i]!.x, y: origin.y + dy + arranged.offsets[i]!.y, w: add.w, h: add.h };
      for (const hit of collisions(obstacles, box)) need = Math.max(need, hit.y + hit.h + gap - box.y);
    }
    if (need === 0) break;
    if (step >= MAX_STEPS) return { ok: false, index: first.index, message: "There is no free place for these elements." };
    dy += Math.max(need, 1);
  }

  grouped.forEach((add, i) => {
    const position = { x: origin.x + arranged.offsets[i]!.x, y: origin.y + dy + arranged.offsets[i]!.y };
    positions.set(add.index, position);
    addObstacle(obstacles, { ...position, w: add.w, h: add.h });
  });
  return { ok: true, positions };
}
