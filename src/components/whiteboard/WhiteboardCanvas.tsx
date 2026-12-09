import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Minus, Plus } from "lucide-react";

import { elementBounds } from "../../../shared/whiteboard-geometry";
import type { WhiteboardPoint } from "../../../shared/whiteboard-geometry";
import { readingOrder } from "../../../shared/whiteboard-outline";
import { newRouteBudget, ObstacleIndex, routeArrow } from "../../../shared/whiteboard-route";
import type { WhiteboardArrow, WhiteboardBox, WhiteboardBrand, WhiteboardClaim, WhiteboardElement } from "../../../shared/whiteboard";
import { t } from "@/lib/i18n";
import { zoomAt } from "@/lib/team-canvas";
import { WhiteboardDropNotices } from "./WhiteboardDropNotices";
import { WhiteboardElementView } from "./WhiteboardElement";
import { WhiteboardOverlay } from "./WhiteboardOverlay";
import { WhiteboardTextEditor, type TextEdit } from "./WhiteboardTextEditor";
import { useWhiteboardDrop } from "./use-whiteboard-drop";
import { useWhiteboardInput } from "./use-whiteboard-input";
import { OVERVIEW_ELEMENTS, useWhiteboardSnapshot } from "./use-whiteboard-snapshot";
import { useWhiteboardKeys } from "./use-whiteboard-keys";
import type { WhiteboardEditor } from "./use-whiteboard-undo";
import { clampScale, FALLBACK_SIZE, fitView, saveCamera, savedCamera, worldBox, ZOOM_STEP } from "./whiteboard-camera";
import type { View } from "./whiteboard-camera";
import {
  boxContains, buildGrid, byZ, elementBoxes, mountedIds, textField, textOfElement, unionBox,
} from "./whiteboard-model";
import type { ElementMap, ToolId } from "./whiteboard-model";

class Shown extends Map<string, WhiteboardElement> {
  private readonly base: ElementMap;
  private readonly over: ReadonlyMap<string, WhiteboardElement>;

  constructor(base: ElementMap, over: ReadonlyMap<string, WhiteboardElement>) {
    super();
    this.base = base;
    this.over = over;
  }

  override get(id: string): WhiteboardElement | undefined {
    return this.over.get(id) ?? this.base.get(id);
  }

  override has(id: string): boolean {
    return this.over.has(id) || this.base.has(id);
  }
}

const REMOUNT_MS = 100;
/** The page counts as still this long after the last pan move. */
const PINNED_MAX = 50;
/** A zoom change this large (a factor of about 1.4) draws the elements again, so zooming in lets go of what left the view. */
const MOUNT_ZOOM_STEP = 0.35;

const CURSORS: Partial<Record<ToolId, string>> = { hand: "grab", sticky: "crosshair", shape: "crosshair", text: "text", pen: "crosshair", frame: "crosshair", arrow: "crosshair", eraser: "cell" };

export function WhiteboardCanvas({
  boardId, page, seq, status, elements, brand, claims, marks, tool, readOnly, selected, onSelect, editing, onEdit, onTool, editor, avatar, botName, announce,
}: {
  boardId: string;
  page: string;
  seq: number;
  status: string;
  elements: ElementMap;
  brand?: WhiteboardBrand;
  claims: readonly WhiteboardClaim[];
  marks: Readonly<Record<string, string>>;
  tool: ToolId;
  readOnly: boolean;
  selected: readonly string[];
  onSelect: (ids: string[]) => void;
  editing: string | null;
  onEdit: (id: string | null) => void;
  onTool: (tool: ToolId) => void;
  editor: WhiteboardEditor;
  avatar: (botId: string, size: number) => ReactNode;
  botName: (botId: string) => string;
  announce: (text: string) => void;
}) {
  const hintId = useId();
  const viewport = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const zoomLabel = useRef<HTMLButtonElement>(null);
  const cameraKey = `${boardId}:${page}`;
  const keyRef = useRef(cameraKey);
  keyRef.current = cameraKey;
  const viewRef = useRef<View>(savedCamera(cameraKey) ?? { x: 0, y: 0, scale: 1 });
  const sizeRef = useRef(FALLBACK_SIZE);
  const regionRef = useRef<WhiteboardBox>({ x: 0, y: 0, w: 0, h: 0 });
  const [tick, setTick] = useState(0);
  const [overview, setOverview] = useState(false);
  const fitted = useRef("");
  const snapshot = useWhiteboardSnapshot(boardId, page, seq, elements.size);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const nextView = useRef<View | null>(null);
  const frame = useRef<number | undefined>(undefined);

  const boxes = useMemo(() => elementBoxes(elements), [elements]);
  const grid = useMemo(() => buildGrid(boxes), [boxes]);
  const gridRef = useRef(grid);
  gridRef.current = grid;
  const overviewOn = useRef(false);
  const obstacles = useMemo(
    () => new ObstacleIndex([...elements.values()].filter((el) => el.type === "sticky" || el.type === "shape").map((el) => boxes.get(el.id)!)),
    [elements, boxes],
  );

  const regionScale = useRef(1);
  const lastRemount = useRef(0);
  const pendingRemount = useRef<number | undefined>(undefined);
  const checkRegion = useCallback(() => {
    if (overviewOn.current) return;
    const { w, h } = sizeRef.current;
    const zoomed = Math.abs(Math.log(viewRef.current.scale / regionScale.current)) > MOUNT_ZOOM_STEP;
    if (!zoomed && boxContains(regionRef.current, worldBox(viewRef.current, w, h))) return;
    const remount = () => {
      pendingRemount.current = undefined;
      lastRemount.current = performance.now();
      setTick((n) => n + 1);
    };
    const wait = lastRemount.current + REMOUNT_MS - performance.now();
    if (wait <= 0) remount();
    else if (pendingRemount.current === undefined) pendingRemount.current = window.setTimeout(remount, wait);
  }, []);
  useEffect(() => () => window.clearTimeout(pendingRemount.current), []);

  const judged = useRef<{ view: View; w: number; h: number; snapshot: unknown } | null>(null);
  const judgeOverview = useCallback(() => {
    const { w, h } = sizeRef.current;
    const view = viewRef.current;
    const before = judged.current;
    if (before && before.snapshot === snapshotRef.current && before.w === w && before.h === h && before.view.scale === view.scale && Math.abs(before.view.x - view.x) < w * 0.2 && Math.abs(before.view.y - view.y) < h * 0.2) return;
    judged.current = { view, w, h, snapshot: snapshotRef.current };
    const want = snapshotRef.current !== null && gridRef.current.query(worldBox(view, w, h)).size > OVERVIEW_ELEMENTS;
    if (want === overviewOn.current) return;
    overviewOn.current = want;
    setOverview(want);
  }, []);

  const applyView = useCallback((next: View) => {
    if (frame.current !== undefined) { cancelAnimationFrame(frame.current); frame.current = undefined; }
    nextView.current = null;
    viewRef.current = next;
    const node = world.current;
    if (node) {
      node.style.transform = `translate(${next.x}px, ${next.y}px) scale(${next.scale})`;
      node.style.setProperty("--wb-inv", String(1 / next.scale));
    }
    const area = viewport.current;
    if (area) {
      area.style.backgroundSize = `${24 * next.scale}px ${24 * next.scale}px`;
      area.style.backgroundPosition = `${next.x}px ${next.y}px`;
    }
    if (zoomLabel.current) zoomLabel.current.textContent = `${Math.round(next.scale * 100)}%`;
    saveCamera(keyRef.current, next);
    judgeOverview();
    checkRegion();
  }, [checkRegion, judgeOverview]);

  const scheduleView = useCallback((next: View) => {
    nextView.current = next;
    if (frame.current !== undefined) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = undefined;
      const queued = nextView.current;
      if (queued) applyView(queued);
    });
  }, [applyView]);
  useEffect(() => () => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
  }, []);
  useEffect(() => { judged.current = null; judgeOverview(); }, [snapshot, grid, judgeOverview]);

  const measure = useCallback(() => {
    const bounds = viewport.current?.getBoundingClientRect();
    sizeRef.current = bounds && bounds.width > 0 && bounds.height > 0 ? { w: bounds.width, h: bounds.height } : FALLBACK_SIZE;
    return sizeRef.current;
  }, []);

  useLayoutEffect(() => {
    if (status !== "ready" || fitted.current === cameraKey) return;
    fitted.current = cameraKey;
    const { w, h } = measure();
    applyView(savedCamera(cameraKey) ?? fitView(unionBox([...boxes.values()]), w, h));
  }, [status, cameraKey, measure, applyView, boxes]);

  useEffect(() => {
    const area = viewport.current;
    if (!area) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const previous = nextView.current ?? viewRef.current;
      const bounds = area.getBoundingClientRect();
      if (event.ctrlKey || event.metaKey) {
        const scale = clampScale(previous.scale * Math.exp(-event.deltaY * 0.006));
        scheduleView(zoomAt(previous, scale, { x: event.clientX - bounds.left, y: event.clientY - bounds.top }));
      } else {
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1;
        scheduleView({ ...previous, x: previous.x - event.deltaX * unit, y: previous.y - event.deltaY * unit });
      }
    };
    area.addEventListener("wheel", wheel, { passive: false });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => { measure(); setTick((n) => n + 1); });
    observer?.observe(area);
    return () => {
      area.removeEventListener("wheel", wheel);
      observer?.disconnect();
    };
  }, [scheduleView, measure]);

  const input = useWhiteboardInput({
    tool, readOnly, viewport, camera: { get: () => viewRef.current, set: (next) => scheduleView(next) }, elements, boxes, grid, selected, select: onSelect,
    editor, startEdit: onEdit, setTool: onTool,
  });
  const { live } = input;
  const getView = useCallback(() => viewRef.current, []);
  const drop = useWhiteboardDrop({ boardId, readOnly, viewport, camera: getView, editor, select: onSelect });
  const { pick } = drop;
  useEffect(() => {
    if (tool !== "image") return;
    pick();
    onTool("select");
  }, [tool, pick, onTool]);

  const shown = useMemo<ElementMap>(() => {
    if (!live || (live.kind !== "move" && live.kind !== "resize")) return elements;
    const over = new Map<string, WhiteboardElement>();
    if (live.kind === "move") {
      for (const id of live.ids) {
        const el = elements.get(id);
        if (!el) continue;
        if (el.type === "arrow") {
          over.set(id, {
            ...el,
            from: "id" in el.from ? el.from : { x: el.from.x + live.dx, y: el.from.y + live.dy },
            to: "id" in el.to ? el.to : { x: el.to.x + live.dx, y: el.to.y + live.dy },
          });
        } else over.set(id, { ...el, x: el.x + live.dx, y: el.y + live.dy } as WhiteboardElement);
      }
    } else {
      const el = elements.get(live.id);
      if (el && el.type !== "arrow" && el.type !== "stroke") {
        const { x, y, w, h } = live.box;
        over.set(el.id, (el.type === "text" || el.type === "table" ? { ...el, x, w } : { ...el, x, y, w, h }) as WhiteboardElement);
      }
    }
    return new Shown(elements, over);
  }, [elements, live]);

  const fit = () => {
    const { w, h } = measure();
    applyView(fitView(unionBox([...boxes.values()]), w, h));
  };

  const keys = useWhiteboardKeys({
    tool, readOnly, elements, boxes,
    order: () => readingOrder([...elements.values()].map((el) => ({ el, box: boxes.get(el.id)! }))).map((item) => item.el.id),
    selected, select: onSelect, editor, startEdit: onEdit,
    center: () => {
      const { w, h } = sizeRef.current;
      const box = worldBox(viewRef.current, w, h);
      return { x: box.x + box.w / 2, y: box.y + box.h / 2 };
    },
    panBy: (dx, dy) => applyView({ ...viewRef.current, x: viewRef.current.x + dx, y: viewRef.current.y + dy }),
    zoomBy: (factor) => {
      const { w, h } = sizeRef.current;
      applyView(zoomAt(viewRef.current, clampScale(viewRef.current.scale * factor), { x: w / 2, y: h / 2 }));
    },
    fit,
    setTool: onTool, announce, cancelGesture: input.cancel,
  });

  const pinKey = [...selected, editing ?? "", keys.connectFrom ?? ""].join("|");
  const mounted = useMemo(() => {
    const { w, h } = sizeRef.current;
    const pinned = pinKey.split("|").filter((id) => id !== "");
    if (overview) return pinned.slice(0, PINNED_MAX);
    const result = mountedIds(grid, boxes, worldBox(viewRef.current, w, h), pinned);
    regionRef.current = result.region;
    regionScale.current = viewRef.current.scale;
    return result.ids;
  }, [grid, boxes, tick, pinKey, overview]);

  const drawn = useMemo(() => mounted.flatMap((id) => shown.get(id) ?? []).sort(byZ), [mounted, shown]);
  const lines = useMemo(() => {
    const budget = newRouteBudget();
    const found = new Map<string, { line: WhiteboardPoint[]; key: string }>();
    for (const el of drawn) {
      if (el.type !== "arrow") continue;
      const line = routeArrow(el as WhiteboardArrow, shown as Map<string, WhiteboardElement>, el.route === "elbow" ? obstacles.near(el, shown as Map<string, WhiteboardElement>) : [], budget);
      found.set(el.id, { line, key: `${el.route ?? "straight"}:${line.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`).join(" ")}` });
    }
    return found;
  }, [drawn, shown, obstacles]);

  const edited = editing ? shown.get(editing) : undefined;
  const finishEdit = (el: WhiteboardElement, edit: TextEdit | null) => {
    onEdit(null);
    if (!edit) return;
    const field = textField(el);
    if (field === null) return;
    const hinted = "hint" in el && el.hint !== undefined;
    if (el.type === "text" && edit.value === "" && !hinted) {
      editor.remove([el.id]);
      onSelect([]);
      return;
    }
    if (edit.value === textOfElement(el) && edit.height === undefined) return;
    editor.patch([{ id: el.id, set: { [field]: edit.value, ...(edit.height === undefined ? {} : { h: edit.height }) } }]);
  };

  const view = viewRef.current;
  const style: CSSProperties = {
    backgroundImage: "radial-gradient(circle, color-mix(in srgb, var(--wb-muted) 30%, transparent) 1px, transparent 1px)",
    backgroundSize: `${24 * view.scale}px ${24 * view.scale}px`,
    backgroundPosition: `${view.x}px ${view.y}px`,
    backgroundColor: "var(--wb-bg)",
    ...(CURSORS[tool] ? { cursor: CURSORS[tool] } : {}),
  };
  const zoom = (factor: number) => {
    const { w, h } = sizeRef.current;
    applyView(zoomAt(viewRef.current, clampScale(viewRef.current.scale * factor), { x: w / 2, y: h / 2 }));
  };
  const button = "flex size-8 items-center justify-center rounded-md text-ink-secondary hover:bg-control hover:text-ink focus-visible:outline-2 focus-visible:outline-accent";

  return (
    <div ref={viewport} role="region" aria-label={t("whiteboard.canvas")} aria-describedby={hintId} tabIndex={0} data-wb-canvas data-wb-tool={tool}
      className="relative min-h-0 flex-1 touch-none overflow-clip outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus" style={style}
      {...input.handlers} {...drop.handlers} onKeyDown={keys.onKeyDown}>
      <span id={hintId} className="sr-only">{t("whiteboard.canvasHint")}</span>
      <div ref={world} data-wb-world className="absolute left-0 top-0 origin-top-left"
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`, ["--wb-inv" as string]: String(1 / view.scale), ...(overview && snapshot !== null ? { willChange: "transform" } : {}) }}>
        {overview && snapshot !== null && (
          <img data-wb-overview src={snapshot.url} alt="" draggable={false} className="pointer-events-none absolute max-w-none select-none"
            style={{ left: snapshot.box.x, top: snapshot.box.y, width: snapshot.box.w, height: snapshot.box.h }} />
        )}
        {drawn.map((el) => {
          const arrow = lines.get(el.id);
          return <WhiteboardElementView key={el.id} el={el} editing={el.id === editing} {...(brand ? { brand } : {})} {...(arrow ? { line: arrow.line, lineKey: arrow.key } : {})} />;
        })}
        <WhiteboardOverlay elements={shown} bounds={(el) => elementBounds(el, shown as Map<string, WhiteboardElement>)} selected={selected} resizable={!readOnly && tool === "select"}
          live={live} claims={claims} marks={marks} page={page} connectFrom={keys.connectFrom} avatar={avatar} botName={botName} />
        {edited && !readOnly && (
          <WhiteboardTextEditor key={edited.id} el={edited} {...(brand ? { brand } : {})} onDone={(edit) => finishEdit(edited, edit)} onType={() => editor.typing(edited.id)} />
        )}
      </div>
      <WhiteboardDropNotices notices={drop.notices} dismiss={drop.dismiss} inputRef={drop.inputRef} onPicked={drop.onPicked} />
      <div data-wb-ui className="pointer-events-none absolute bottom-4 right-4 flex">
        <div className="pointer-events-auto flex items-center gap-0.5 rounded-xl border border-hairline/60 bg-panel p-1">
          <button type="button" aria-label={t("canvas.zoomOut")} onClick={() => zoom(1 / ZOOM_STEP)} className={button}><Minus size={16} aria-hidden /></button>
          <button ref={zoomLabel} type="button" aria-label={t("whiteboard.fit")} title={t("whiteboard.fit")} onClick={fit}
            className="min-w-12 rounded-md px-1 py-2 text-[11px] tabular-nums text-ink-secondary hover:bg-control focus-visible:outline-2 focus-visible:outline-accent">{Math.round(view.scale * 100)}%</button>
          <button type="button" aria-label={t("canvas.zoomIn")} onClick={() => zoom(ZOOM_STEP)} className={button}><Plus size={16} aria-hidden /></button>
        </div>
      </div>
    </div>
  );
}
