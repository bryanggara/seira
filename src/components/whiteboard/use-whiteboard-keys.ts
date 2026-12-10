import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

import type { WhiteboardPoint } from "../../../shared/whiteboard-geometry";
import type { WhiteboardBox, WhiteboardElement } from "../../../shared/whiteboard";
import { t } from "@/lib/i18n";
import type { WhiteboardEditor } from "./use-whiteboard-undo";
import { connectable, isCreateTool, KEY_STEP, KEY_STEP_FAR, MIN_SIZE, newElement, textField } from "./whiteboard-model";
import type { ElementMap, ToolId } from "./whiteboard-model";

const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const PAN_STEP = 60;
const ZOOM_STEP = 1.2;

export interface KeyDeps {
  tool: ToolId;
  readOnly: boolean;
  elements: ElementMap;
  boxes: ReadonlyMap<string, WhiteboardBox>;
  /** The ids of the page in reading order. */
  order: () => string[];
  selected: readonly string[];
  select(ids: string[]): void;
  editor: WhiteboardEditor;
  startEdit(id: string): void;
  center(): WhiteboardPoint;
  panBy(dx: number, dy: number): void;
  zoomBy(factor: number): void;
  fit(): void;
  setTool(tool: ToolId): void;
  announce(text: string): void;
  cancelGesture(): void;
}

export function describe(el: WhiteboardElement): string {
  const kind = t(`whiteboard.kind.${el.type}`);
  const text = textField(el) === null ? "" : String((el as unknown as Record<string, unknown>)[textField(el)!] ?? "").slice(0, 40);
  return text === "" ? kind : `${kind}: ${text}`;
}

function nudge(el: WhiteboardElement, dx: number, dy: number): Record<string, unknown> {
  if (el.type === "arrow") {
    const set: Record<string, unknown> = {};
    if (!("id" in el.from)) set.from = { x: Math.round(el.from.x + dx), y: Math.round(el.from.y + dy) };
    if (!("id" in el.to)) set.to = { x: Math.round(el.to.x + dx), y: Math.round(el.to.y + dy) };
    return set;
  }
  return { x: Math.round(el.x + dx), y: Math.round(el.y + dy) };
}

/** The same changes the pointer makes, from the keyboard: move, resize, connect, create, edit, delete and pick. */
export function useWhiteboardKeys(deps: KeyDeps) {
  const latest = useRef(deps);
  latest.current = deps;
  const [connectFrom, setConnectFrom] = useState<string | null>(null);

  const targets = (from: string) => latest.current.order().filter((id) => id !== from && connectable(latest.current.elements.get(id)!));

  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const d = latest.current;
    if (event.target instanceof HTMLElement && event.target.matches("input, textarea, select, [contenteditable=true]")) return;
    if (event.ctrlKey || event.metaKey) return;
    const { key } = event;
    const shown = (id: string) => { const el = d.elements.get(id); return el ? describe(el) : ""; };

    if (connectFrom !== null) {
      if (key === "Escape") {
        event.preventDefault();
        setConnectFrom(null);
        d.select([connectFrom]);
      } else if (key === "Enter") {
        event.preventDefault();
        const to = d.selected[0];
        if (to !== undefined && to !== connectFrom && !d.readOnly) {
          d.editor.add([{ type: "arrow", from: { id: connectFrom }, to: { id: to }, head: "end", route: "straight" }]);
          d.announce(t("whiteboard.connected", { from: shown(connectFrom), to: shown(to) }));
        }
        setConnectFrom(null);
      } else if (key === "Tab" || ARROWS[key]) {
        event.preventDefault();
        const list = targets(connectFrom);
        if (list.length === 0) return;
        const step = key === "Tab" ? (event.shiftKey ? -1 : 1) : ARROWS[key]![0] + ARROWS[key]![1];
        const at = list.indexOf(d.selected[0] ?? "");
        const next = list[(at + step + list.length) % list.length]!;
        d.select([next]);
        d.announce(shown(next));
      }
      return;
    }

    if (key === "Escape") {
      d.cancelGesture();
      d.select([]);
      if (d.tool !== "select") d.setTool("select");
      return;
    }
    if (key === "Tab") {
      const order = d.order();
      const at = d.selected.length > 0 ? order.indexOf(d.selected.at(-1)!) : -1;
      const next = at + (event.shiftKey ? -1 : 1);
      if (next < 0 || next >= order.length) {
        if (d.selected.length > 0) d.select([]);
        return;
      }
      event.preventDefault();
      d.select([order[next]!]);
      d.announce(t("whiteboard.selected", { item: shown(order[next]!) }));
      return;
    }
    if (key === "Enter") {
      if (d.readOnly) return;
      if (d.selected.length === 1 && d.tool === "select") {
        const el = d.elements.get(d.selected[0]!);
        if (el && textField(el) !== null) {
          event.preventDefault();
          d.startEdit(el.id);
        }
      } else if (isCreateTool(d.tool)) {
        event.preventDefault();
        const [added] = d.editor.add([newElement(d.tool, d.center())]);
        if (added !== undefined) {
          d.select([added]);
          d.setTool("select");
          d.startEdit(added);
        }
      }
      return;
    }
    if ((key === "Delete" || key === "Backspace") && d.selected.length > 0 && !d.readOnly) {
      event.preventDefault();
      d.editor.remove(d.selected);
      d.select([]);
      return;
    }
    const arrow = ARROWS[key];
    if (arrow) {
      event.preventDefault();
      if (d.selected.length === 0 || d.readOnly) {
        d.panBy(-arrow[0] * PAN_STEP, -arrow[1] * PAN_STEP);
        return;
      }
      const amount = event.shiftKey ? KEY_STEP_FAR : KEY_STEP;
      const picked = d.selected.flatMap((id) => d.elements.get(id) ?? []);
      if (event.altKey) {
        d.editor.patch(picked.flatMap((el) => {
          const box = d.boxes.get(el.id);
          if (!box || el.type === "arrow" || el.type === "stroke") return [];
          const w = Math.max(MIN_SIZE, Math.round(box.w + arrow[0] * amount));
          const h = Math.max(MIN_SIZE, Math.round(box.h + arrow[1] * amount));
          return [{ id: el.id, set: el.type === "text" || el.type === "table" ? { w } : { w, h } }];
        }));
      } else {
        d.editor.patch(picked.map((el) => ({ id: el.id, set: nudge(el, arrow[0] * amount, arrow[1] * amount) })));
      }
      return;
    }
    if (key === "+" || key === "=") { event.preventDefault(); d.zoomBy(ZOOM_STEP); return; }
    if (key === "-") { event.preventDefault(); d.zoomBy(1 / ZOOM_STEP); return; }
    if (key === "0") { event.preventDefault(); d.fit(); return; }
    if ((key === "c" || key === "C") && !event.altKey && d.selected.length === 1 && !d.readOnly) {
      const el = d.elements.get(d.selected[0]!);
      if (el && connectable(el)) {
        event.preventDefault();
        setConnectFrom(el.id);
        d.announce(t("whiteboard.connecting", { item: describe(el) }));
      }
    }
  };

  return { onKeyDown, connectFrom, cancelConnect: () => setConnectFrom(null) };
}
