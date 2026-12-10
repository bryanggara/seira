import { useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react";

import type { SpatialGrid, WhiteboardPoint } from "../../../shared/whiteboard-geometry";
import { simplifyStroke } from "../../../shared/whiteboard-stroke";
import type { WhiteboardBox, WhiteboardElement, WhiteboardEnd } from "../../../shared/whiteboard";
import type { Handle, Live } from "./WhiteboardOverlay";
import type { WhiteboardEditor } from "./use-whiteboard-undo";
import type { View } from "./whiteboard-camera";
import {
  boxContains, hitAt, isCreateTool, MIN_SIZE, newElement, normalBox, PEN_WIDTH, textField,
} from "./whiteboard-model";
import type { ElementMap, ToolId } from "./whiteboard-model";

const DRAG_THRESHOLD = 4;

type Gesture =
  | { kind: "pan"; id: number; start: WhiteboardPoint; origin: View; moved: boolean }
  | { kind: "move"; id: number; start: WhiteboardPoint; ids: string[]; moved: boolean; delta: WhiteboardPoint }
  | { kind: "resize"; id: number; start: WhiteboardPoint; el: WhiteboardElement; origin: WhiteboardBox; handle: Handle; moved: boolean; box: WhiteboardBox }
  | { kind: "marquee"; id: number; start: WhiteboardPoint; base: string[]; moved: boolean }
  | { kind: "draft"; id: number; start: WhiteboardPoint; tool: "sticky" | "shape" | "text" | "frame"; moved: boolean }
  | { kind: "arrow"; id: number; start: WhiteboardPoint; moved: boolean }
  | { kind: "pen"; id: number; points: number[]; moved: boolean }
  | { kind: "erase"; id: number; ids: Set<string>; moved: boolean };

export interface InputDeps {
  tool: ToolId;
  readOnly: boolean;
  viewport: RefObject<HTMLElement | null>;
  camera: { get(): View; set(view: View): void };
  elements: ElementMap;
  boxes: ReadonlyMap<string, WhiteboardBox>;
  grid: SpatialGrid;
  selected: readonly string[];
  select(ids: string[]): void;
  editor: WhiteboardEditor;
  startEdit(id: string): void;
  setTool(tool: ToolId): void;
}

const round = (n: number) => Math.round(n);

function resized(origin: WhiteboardBox, handle: Handle, dx: number, dy: number, widthOnly: boolean): WhiteboardBox {
  let { x, y, w, h } = origin;
  if (handle.includes("e")) w = Math.max(MIN_SIZE, origin.w + dx);
  if (handle.includes("w")) { w = Math.max(MIN_SIZE, origin.w - dx); x = origin.x + origin.w - w; }
  if (!widthOnly && handle.includes("s")) h = Math.max(MIN_SIZE, origin.h + dy);
  if (!widthOnly && handle.includes("n")) { h = Math.max(MIN_SIZE, origin.h - dy); y = origin.y + origin.h - h; }
  return { x, y, w, h };
}

export function useWhiteboardInput(deps: InputDeps) {
  const latest = useRef(deps);
  latest.current = deps;
  const gesture = useRef<Gesture | null>(null);
  const [live, setLive] = useState<Live | null>(null);

  const toWorld = (event: { clientX: number; clientY: number }): WhiteboardPoint => {
    const d = latest.current;
    const bounds = d.viewport.current?.getBoundingClientRect();
    const view = d.camera.get();
    return { x: (event.clientX - (bounds?.left ?? 0) - view.x) / view.scale, y: (event.clientY - (bounds?.top ?? 0) - view.y) / view.scale };
  };
  const idUnder = (target: EventTarget | null): string | undefined =>
    target instanceof Element ? target.closest<HTMLElement>("[data-wb-id]")?.dataset.wbId : undefined;

  const end = (world: WhiteboardPoint, skip?: string): WhiteboardEnd => {
    const d = latest.current;
    const hit = hitAt(d.grid, d.elements, d.boxes, world, skip === undefined ? undefined : new Set([skip]));
    return hit ? { id: hit.id } : { x: round(world.x), y: round(world.y) };
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    const d = latest.current;
    if ((event.button !== 0 && event.button !== 1) || gesture.current) return;
    if ((event.target as Element).closest?.("[data-wb-editor], [data-wb-ui]")) return;
    event.currentTarget.focus({ preventScroll: true });
    const world = toWorld(event);
    const client = { x: event.clientX, y: event.clientY };
    const id = event.pointerId;
    const tool: ToolId = event.button === 1 ? "hand" : d.tool;
    const capture = () => event.currentTarget.setPointerCapture?.(id);
    if (tool === "hand") {
      gesture.current = { kind: "pan", id, start: client, origin: d.camera.get(), moved: false };
      return capture();
    }
    if (tool === "select") {
      const handle = (event.target as Element).closest<HTMLElement>("[data-wb-handle]")?.dataset.wbHandle as Handle | undefined;
      const only = d.selected.length === 1 ? d.elements.get(d.selected[0]!) : undefined;
      const box = only ? d.boxes.get(only.id) : undefined;
      if (handle && only && box && !d.readOnly) {
        gesture.current = { kind: "resize", id, start: client, el: only, origin: box, handle, moved: false, box };
        return capture();
      }
      const hit = idUnder(event.target) ?? hitAt(d.grid, d.elements, d.boxes, world)?.id;
      if (hit !== undefined) {
        let next = d.selected.includes(hit) ? [...d.selected] : [hit];
        if (event.shiftKey) next = d.selected.includes(hit) ? d.selected.filter((one) => one !== hit) : [...d.selected, hit];
        d.select(next);
        if (!d.readOnly && next.includes(hit)) gesture.current = { kind: "move", id, start: client, ids: next, moved: false, delta: { x: 0, y: 0 } };
        else return;
        return capture();
      }
      gesture.current = { kind: "marquee", id, start: world, base: event.shiftKey ? [...d.selected] : [], moved: false };
      return capture();
    }
    if (d.readOnly) return;
    if (isCreateTool(tool)) gesture.current = { kind: "draft", id, start: world, tool, moved: false };
    else if (tool === "arrow") gesture.current = { kind: "arrow", id, start: world, moved: false };
    else if (tool === "pen") gesture.current = { kind: "pen", id, points: [world.x, world.y], moved: false };
    else if (tool === "eraser") {
      const hit = idUnder(event.target) ?? hitAt(d.grid, d.elements, d.boxes, world)?.id;
      gesture.current = { kind: "erase", id, ids: new Set(hit === undefined ? [] : [hit]), moved: false };
      if (hit !== undefined) setLive({ kind: "erase", ids: [hit] });
    } else return;
    capture();
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    const d = latest.current;
    if (!g || g.id !== event.pointerId) return;
    const view = d.camera.get();
    if (g.kind === "pen") {
      const world = toWorld(event);
      const lx = g.points.at(-2)!;
      const ly = g.points.at(-1)!;
      if (Math.hypot(world.x - lx, world.y - ly) * view.scale < 1.5) return;
      g.points.push(world.x, world.y);
      g.moved = true;
      setLive({ kind: "pen", points: [...g.points] });
      return;
    }
    if (g.kind === "erase") {
      const world = toWorld(event);
      const hit = idUnder(document.elementFromPoint?.(event.clientX, event.clientY) ?? null) ?? hitAt(d.grid, d.elements, d.boxes, world)?.id;
      if (hit !== undefined && !g.ids.has(hit)) {
        g.ids.add(hit);
        g.moved = true;
        setLive({ kind: "erase", ids: [...g.ids] });
      }
      return;
    }
    if ((g.kind === "pan" || g.kind === "move" || g.kind === "resize") && !g.moved
      && Math.hypot(event.clientX - g.start.x, event.clientY - g.start.y) < DRAG_THRESHOLD) return;
    if (g.kind === "pan") {
      g.moved = true;
      d.camera.set({ ...g.origin, x: g.origin.x + event.clientX - g.start.x, y: g.origin.y + event.clientY - g.start.y });
      return;
    }
    const world = toWorld(event);
    if ((g.kind === "marquee" || g.kind === "draft" || g.kind === "arrow") && !g.moved && Math.hypot(world.x - g.start.x, world.y - g.start.y) * view.scale < DRAG_THRESHOLD) return;
    g.moved = true;
    if (g.kind === "move") {
      const dx = (event.clientX - g.start.x) / view.scale;
      const dy = (event.clientY - g.start.y) / view.scale;
      g.delta = { x: dx, y: dy };
      setLive({ kind: "move", ids: g.ids, dx, dy });
    } else if (g.kind === "resize") {
      const widthOnly = g.el.type === "text" || g.el.type === "table";
      g.box = resized(g.origin, g.handle, (event.clientX - g.start.x) / view.scale, (event.clientY - g.start.y) / view.scale, widthOnly);
      setLive({ kind: "resize", id: g.el.id, box: g.box });
    } else if (g.kind === "marquee") setLive({ kind: "marquee", box: normalBox(g.start, world) });
    else if (g.kind === "draft") setLive({ kind: "draft", tool: g.tool, box: normalBox(g.start, world) });
    else if (g.kind === "arrow") setLive({ kind: "arrow", from: g.start, to: world });
  };

  const finish = (event: ReactPointerEvent<HTMLElement> | null, cancelled: boolean) => {
    const g = gesture.current;
    const d = latest.current;
    if (!g || (event && g.id !== event.pointerId)) return;
    gesture.current = null;
    setLive(null);
    if (event?.currentTarget.hasPointerCapture?.(g.id)) event.currentTarget.releasePointerCapture(g.id);
    if (cancelled) {
      if (g.kind === "pan") d.camera.set(g.origin);
      return;
    }
    const world = event ? toWorld(event) : null;
    switch (g.kind) {
      case "pan":
        return;
      case "move": {
        if (!g.moved) return;
        const items = g.ids.flatMap((id) => {
          const el = d.elements.get(id);
          if (!el) return [];
          const dx = round(g.delta.x);
          const dy = round(g.delta.y);
          if (dx === 0 && dy === 0) return [];
          if (el.type === "arrow") {
            const set: Record<string, unknown> = {};
            if (!("id" in el.from)) set.from = { x: round(el.from.x + dx), y: round(el.from.y + dy) };
            if (!("id" in el.to)) set.to = { x: round(el.to.x + dx), y: round(el.to.y + dy) };
            return [{ id, set }];
          }
          return [{ id, set: { x: round(el.x + dx), y: round(el.y + dy) } }];
        });
        if (items.length > 0) d.editor.patch(items);
        return;
      }
      case "resize": {
        if (!g.moved) return;
        const { x, y, w, h } = g.box;
        const set = g.el.type === "text" || g.el.type === "table" ? { x: round(x), w: round(w) } : { x: round(x), y: round(y), w: round(w), h: round(h) };
        d.editor.patch([{ id: g.el.id, set }]);
        return;
      }
      case "marquee": {
        if (!g.moved || !world) {
          d.select(g.base);
          return;
        }
        const box = normalBox(g.start, world);
        const ids = [...d.grid.query(box)].filter((id) => {
          const el = d.elements.get(id);
          const placed = d.boxes.get(id);
          return el !== undefined && placed !== undefined && (el.type !== "frame" || boxContains(box, placed));
        });
        d.select([...new Set([...g.base, ...ids])]);
        return;
      }
      case "draft": {
        if (!world) return;
        const box = g.moved ? normalBox(g.start, world) : undefined;
        const [added] = d.editor.add([newElement(g.tool, g.start, box)]);
        if (added !== undefined) {
          d.select([added]);
          d.setTool("select");
          d.startEdit(added);
        }
        return;
      }
      case "arrow": {
        if (!world) return;
        const from = end(g.start);
        const to = end(world, "id" in from ? from.id : undefined);
        if (!g.moved && !("id" in from)) return;
        if ("id" in from && "id" in to && from.id === to.id) return;
        if (!("id" in from) && !("id" in to) && Math.hypot(from.x - to.x, from.y - to.y) < MIN_SIZE) return;
        const [added] = d.editor.add([{ type: "arrow", from, to, head: "end", route: "straight" }]);
        if (added !== undefined) {
          d.select([added]);
          d.setTool("select");
        }
        return;
      }
      case "pen": {
        const x0 = round(g.points[0]!);
        const y0 = round(g.points[1]!);
        const relative = g.points.map((value, i) => value - (i % 2 === 0 ? x0 : y0));
        const points = relative.length >= 4 ? simplifyStroke(relative) : [0, 0, 1, 0];
        d.editor.add([{ type: "stroke", x: x0, y: y0, points: points.length >= 4 ? points : [0, 0, 1, 0], color: "ink", width: PEN_WIDTH }]);
        return;
      }
      case "erase": {
        if (g.ids.size > 0) d.editor.remove([...g.ids]);
        return;
      }
    }
  };

  const onDoubleClick = (event: ReactMouseEvent<HTMLElement>) => {
    const d = latest.current;
    if (d.readOnly || d.tool !== "select" || (event.target as Element).closest?.("[data-wb-editor]")) return;
    const id = idUnder(event.target) ?? hitAt(d.grid, d.elements, d.boxes, toWorld(event))?.id;
    const el = id === undefined ? undefined : d.elements.get(id);
    if (el && textField(el) !== null) {
      d.select([el.id]);
      d.startEdit(el.id);
    }
  };

  return {
    live,
    cancel: () => finish(null, true),
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: (event: ReactPointerEvent<HTMLElement>) => finish(event, false),
      onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => finish(event, true),
      onDoubleClick,
    },
  };
}
