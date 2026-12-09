import { fileURLToPath } from "node:url";
import { glancePageHtml } from "./glance-page.mjs";
import { boundsAt, positionFromDrop, validPosition, visorArea } from "./glance-position.mjs";

export const GLANCE_WINDOW = Object.freeze({ gap: 8, start: Object.freeze({ width: 380, height: 48 }), maxWidth: 640, maxHeight: 520, fadeMs: 180 });

/**
 * Top centre of the primary display. macOS takes the very top, so the visor grows out of the notch; Windows and X11 keep it under the work area's edge.
 * `topInset`: px a top panel reserves when the work area does not show it (XWayland on a tiling compositor). It never adds to a real work area.
 */
export function glanceBounds(display, platform, size, topInset = 0) {
  const width = Math.round(size.width), height = Math.round(size.height);
  return {
    x: Math.round(display.bounds.x + (display.bounds.width - width) / 2),
    y: platform === "darwin" ? display.bounds.y : Math.max(display.workArea.y, display.bounds.y + topInset) + GLANCE_WINDOW.gap,
    width,
    height,
  };
}

/** A display added, removed or changed can move the visor: its saved display may be gone, or back. */
const SCREEN_EVENTS = Object.freeze(["display-metrics-changed", "display-added", "display-removed"]);

const visors = new WeakSet();

export function isGlanceWindow(win) {
  return visors.has(win);
}

const inRange = (value, max) => typeof value === "number" && Number.isFinite(value) && value >= 1 && value <= max;
const DRAG_FAR = 100_000;
const dragStep = (request) => Boolean(request) && typeof request === "object" && Number.isSafeInteger(request.round) && Number.isSafeInteger(request.gesture) && request.gesture > 0 && [request.dx, request.dy].every((value) => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= DRAG_FAR);

/**
 * Where the visor goes: at its saved spot when that display is still there and the spot still fits, else at the default of
 * `glanceBounds`. `moved`: it left the default; `below`: it keeps the bottom edge, so it grows upwards.
 */
export function glancePlacement({ position, displays, primary, platform, size, topInset = 0 }) {
  const display = position ? displays.find((entry) => entry.id === position.display) : null;
  const at = display ? boundsAt(position, visorArea(display, display.id === primary.id ? topInset : 0), size) : null;
  return at ? { bounds: at, moved: true, below: position.end === "bottom" } : { bounds: glanceBounds(primary, platform, size, topInset), moved: false, below: false };
}

/**
 * `position`: the spot saved by the last drag, or null for the default. `onMoved(position)`: the person dropped the visor
 * somewhere; main saves the spot. Without it the visor cannot be dragged (the Wayland helper has no settings to keep it in).
 * `onContextMenu(win)`: a right-click on the visor; main pops its menu over `win`.
 */
export function createGlanceWindow({ BrowserWindow, screen, platform = process.platform, topInset = 0, preload = fileURLToPath(new URL("./glance-preload.cjs", import.meta.url)), setTimer = setTimeout, position = null, onMoved = null, onContextMenu = null }) {
  let win = null, loaded = false, shown = false, payload = null, size = GLANCE_WINDOW.start, tracking = null, inset = topInset;
  // `gesture`: the drag main is following, { id, grab, at }. `round` goes up each time main cancels one; the page sends it
  // with every step, so a late step from a cancelled gesture, even a start still on its way, is turned away.
  let spot = validPosition(position), gesture = null, round = 1, look = null;
  const insetNow = () => (typeof inset === "function" ? inset() : inset);
  const placement = () => {
    const primary = screen.getPrimaryDisplay();
    return glancePlacement({ position: spot, displays: screen.getAllDisplays?.() ?? [primary], primary, platform, size, topInset: insetNow() });
  };
  const bounds = () => placement().bounds;
  const live = (target) => Boolean(target) && !target.isDestroyed();
  const onScreen = (box) => (screen.getAllDisplays?.() ?? [screen.getPrimaryDisplay()]).some(({ bounds: area }) =>
    box.x < area.x + area.width && box.x + box.width > area.x && box.y < area.y + area.height && box.y + box.height > area.y);
  const lookOf = (placed) => ({ attached: payload?.attached === true && !placed.moved, below: placed.below, movable: Boolean(onMoved), round });
  const place = () => {
    if (!live(win)) return;
    if (gesture?.at) {
      const box = { ...gesture.at, width: size.width, height: size.height };
      if (onScreen(box)) { win.setBounds(box); return; }
      // A visor that shrank mid-drag, with its drop lost, could sit on no display at all:
      // the drag ends there and the visor goes back to its saved spot or the default, where it can be reached.
      cancel();
    }
    const placed = placement(), next = lookOf(placed);
    win.setBounds(placed.bounds);
    // The page rounds its corners and grows from the edge it keeps, so it hears where it now is.
    if (look && JSON.stringify(next) !== JSON.stringify(look) && loaded && payload) paint();
  };

  function create() {
    const target = new BrowserWindow({
      // Electron/macOS: a panel does not take focus from the app in front.
      ...(platform === "darwin" ? { type: "panel" } : {}),
      ...bounds(),
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      show: false,
      // Electron/macOS: lets a click on an inactive window reach the page.
      acceptFirstMouse: true,
      hiddenInMissionControl: true,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, preload },
    });
    visors.add(target);
    target.excludedFromShownWindowsMenu = true;
    target.setAlwaysOnTop(true, "screen-saver");
    // Electron/macOS: skipTransformProcessType keeps the Dock icon.
    target.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    target.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    target.webContents.on("will-navigate", (event) => event.preventDefault());
    target.webContents.on("context-menu", (event) => {
      event?.preventDefault?.();
      if (win === target && onContextMenu) onContextMenu(target);
    });
    target.webContents.on("did-finish-load", () => {
      if (win !== target) return;
      loaded = true;
      if (payload) paint();
    });
    target.webContents.on("render-process-gone", () => { if (win === target) { cancel(); place(); } });
    target.on("closed", () => { if (win === target) { win = null; loaded = false; shown = false; cancel(); untrack(); } });
    tracking = () => { cancel(); place(); };
    for (const name of SCREEN_EVENTS) screen.on(name, tracking);
    target.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(glancePageHtml())}`).catch(() => {});
    return target;
  }

  function paint() {
    look = lookOf(placement());
    win.webContents.executeJavaScript(`render(${JSON.stringify({ ...payload, ...look })})`).catch(() => {});
  }

  /** Ends the drag main follows without saving it, so the visor goes back to its saved spot or the default. */
  function cancel() {
    gesture = null;
    round++;
  }

  function untrack() {
    if (tracking) for (const name of SCREEN_EVENTS) screen.removeListener(name, tracking);
    tracking = null;
  }

  return {
    render(next) {
      payload = next;
      if (!live(win)) { cancel(); win = create(); loaded = false; shown = false; }
      if (loaded) paint();
    },
    /** The visor page asks for the size of what it shows; the window grows or shrinks to it, so no clear area blocks a click. */
    setSize(request) {
      if (!live(win) || !request || !inRange(request.width, GLANCE_WINDOW.maxWidth) || !inRange(request.height, GLANCE_WINDOW.maxHeight)) return false;
      size = { width: request.width, height: request.height };
      place();
      // Once a hide has begun the window stays hidden: a request from a paint begun before the fade would show the old view again.
      if (!shown && payload) { shown = true; win.showInactive(); }
      return true;
    },
    /** A new top inset (px); a live visor moves at once. */
    setTopInset(next) { inset = next; place(); },
    /**
     * The page drags the visor: `dx`, `dy` are px the pointer moved since it was pressed, `start` is the first step, `end`
     * the drop, which snaps the visor to a near edge and hands the spot to `onMoved`, and `cancel` puts it back. Each step
     * carries its `gesture` and the `round` it began in; a step from a gesture main is not following does nothing.
     */
    drag(request) {
      if (!onMoved || !live(win) || !shown || !dragStep(request) || request.round !== round) return false;
      if (request.start === true) gesture = { id: request.gesture, grab: win.getBounds(), at: null };
      else if (gesture?.id !== request.gesture) return false;
      if (request.cancel === true) { gesture = null; place(); return true; }
      const { grab } = gesture;
      const at = { x: Math.round(grab.x + request.dx), y: Math.round(grab.y + request.dy) };
      if (request.end !== true) { gesture.at = at; place(); return true; }
      const box = { ...at, width: size.width, height: size.height };
      // A drop on no display at all ends like a cancel: the visor goes back to its spot and nothing is saved.
      if (!onScreen(box)) { gesture = null; place(); return true; }
      const display = screen.getDisplayNearestPoint({ x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) });
      const dropped = positionFromDrop(box, display, { topInset: display.id === screen.getPrimaryDisplay().id ? insetNow() : 0, gap: GLANCE_WINDOW.gap });
      gesture = null;
      if (dropped) spot = dropped;
      place();
      if (dropped) { try { onMoved(dropped); } catch {} }
      return true;
    },
    /** A saved spot, or null for the default (Reset Glance Position); a live visor moves at once. */
    setPosition(next) { spot = validPosition(next); cancel(); place(); },
    /** Fades the visor out and keeps its window for the next time a bot works. */
    hide() {
      const target = win;
      payload = null;
      cancel();
      if (!live(target) || !shown) return;
      shown = false;
      if (loaded) target.webContents.executeJavaScript("fadeOut()").catch(() => {});
      setTimer(() => { if (win === target && !shown && live(target)) target.hide(); }, GLANCE_WINDOW.fadeMs);
    },
    close() {
      const target = win;
      win = null; loaded = false; shown = false; payload = null;
      cancel();
      untrack();
      if (live(target)) target.destroy();
    },
    contents: () => (live(win) ? win.webContents : null),
    visible: () => shown,
  };
}
