import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createGlanceWindow, glanceBounds, glancePlacement, isGlanceWindow } from "./glance-window.mjs";

function movableWindow({ platform = "win32", position = null, onMoved = () => {}, displays: list = null } = {}) {
  const wins = [];
  class Fake extends EventEmitter {
    constructor() {
      super();
      this.scripts = [];
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, executeJavaScript: async (code) => { this.scripts.push(code); }, loadURL() {} });
      this.box = null;
      wins.push(this);
    }
    loadURL() { return Promise.resolve(); }
    isDestroyed() { return false; }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setBounds(b) { this.box = { ...b }; }
    getBounds() { return { ...this.box }; }
    showInactive() {}
    hide() {}
    destroy() {}
  }
  const primary = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const second = { id: 2, bounds: { x: 1920, y: 0, width: 1280, height: 1024 }, workArea: { x: 1920, y: 0, width: 1280, height: 984 } };
  const state = { displays: list ?? [primary, second] };
  const screen = Object.assign(new EventEmitter(), {
    getPrimaryDisplay: () => primary,
    getAllDisplays: () => state.displays,
    getDisplayNearestPoint: (p) => state.displays.find((d) => p.x >= d.bounds.x && p.x < d.bounds.x + d.bounds.width) ?? primary,
  });
  const visor = createGlanceWindow({ BrowserWindow: Fake, screen, platform, preload: "p.cjs", position, onMoved });
  visor.render({ entries: [], attached: platform === "darwin" });
  wins[0].webContents.emit("did-finish-load");
  visor.setSize({ width: 200, height: 40 });
  return { visor, win: wins[0], wins, screen, state, primary, second };
}
const lastLook = (win) => JSON.parse(win.scripts.at(-1).slice("render(".length, -1));
/** Steps as the page sends them: one gesture at a time, each with the round main last painted when it was pressed. */
function hand(visor, win) {
  let gesture = 0, round = null;
  const at = (dx, dy, extra) => visor.drag({ round, gesture, dx, dy, start: false, end: false, cancel: false, ...extra });
  return {
    start(dx, dy) { gesture++; round = lastLook(win()).round; return at(dx, dy, { start: true }); },
    move: (dx, dy) => at(dx, dy),
    end: (dx, dy) => at(dx, dy, { end: true }),
    cancel: (dx, dy) => at(dx, dy, { cancel: true }),
  };
}

test("dragging the visor moves its window, and the drop snaps it to a near edge and saves the spot", () => {
  const saved = [];
  const { visor, win } = movableWindow({ onMoved: (p) => saved.push(p) });
  const h = hand(visor, () => win);
  assert.deepEqual(win.box, { x: 860, y: 8, width: 200, height: 40 }, "the default spot is unchanged");
  assert.equal(lastLook(win).movable, true);
  assert.equal(h.start(-400, 300), true);
  assert.deepEqual(win.box, { x: 460, y: 308, width: 200, height: 40 });
  visor.setSize({ width: 380, height: 200 });
  assert.deepEqual(win.box, { x: 460, y: 308, width: 380, height: 200 }, "a resize during the drag keeps the window under the pointer");
  visor.setSize({ width: 200, height: 40 });
  assert.equal(h.end(-850, 980), true);
  assert.deepEqual(saved, [{ display: 1, side: "left", x: 8, end: "bottom", y: 8 }]);
  assert.deepEqual(win.box, { x: 8, y: 992, width: 200, height: 40 });
  assert.equal(lastLook(win).below, true, "the page hears it now keeps the bottom edge");
  visor.setSize({ width: 380, height: 300 });
  assert.deepEqual(win.box, { x: 8, y: 732, width: 380, height: 300 }, "at the bottom it grows upwards");
});

test("a visor dropped on another display stays there, and goes back to the default when that display is gone", () => {
  const saved = [];
  const { visor, win, screen, state, primary } = movableWindow({ onMoved: (p) => saved.push(p) });
  const h = hand(visor, () => win);
  h.start(1500, 400);
  h.end(1500, 400);
  assert.deepEqual(saved.at(-1), { display: 2, side: "middle", x: 540, end: "top", y: 408 });
  assert.deepEqual(win.box, { x: 2360, y: 408, width: 200, height: 40 });
  state.displays = [primary];
  screen.emit("display-removed");
  assert.deepEqual(win.box, { x: 860, y: 8, width: 200, height: 40 });
});

test("the minimized pill shows at the spot the visor was dragged to, and Restore brings the full visor back there", () => {
  const spot = { display: 1, side: "right", x: 8, end: "bottom", y: 8 };
  const { visor, win } = movableWindow({ position: spot });
  assert.deepEqual(win.box, { x: 1712, y: 992, width: 200, height: 40 });
  visor.render({ entries: [], attached: false, mini: { label: "Restore Glance" } });
  visor.setSize({ width: 44, height: 16 });
  assert.deepEqual(win.box, { x: 1868, y: 1016, width: 44, height: 16 }, "the pill keeps the same corner gap");
  visor.render({ entries: [], attached: false, mini: null });
  visor.setSize({ width: 200, height: 40 });
  assert.deepEqual(win.box, { x: 1712, y: 992, width: 200, height: 40 });
  visor.setPosition(null);
  visor.setSize({ width: 44, height: 16 });
  assert.deepEqual(win.box, { x: 938, y: 8, width: 44, height: 16 }, "after a reset the pill is back at the top centre");
});

test("a saved spot comes back after a restart; one that no longer fits, or a reset, uses the default", () => {
  const spot = { display: 1, side: "right", x: 8, end: "top", y: 8 };
  assert.deepEqual(movableWindow({ position: spot }).win.box, { x: 1712, y: 8, width: 200, height: 40 });
  assert.deepEqual(movableWindow({ position: { ...spot, side: "middle", x: 5000 } }).win.box, { x: 860, y: 8, width: 200, height: 40 });
  assert.deepEqual(movableWindow({ position: { ...spot, display: 99 } }).win.box, { x: 860, y: 8, width: 200, height: 40 });
  const { visor, win } = movableWindow({ position: spot });
  visor.setPosition(null);
  assert.deepEqual(win.box, { x: 860, y: 8, width: 200, height: 40 });
});

test("a visor wider or taller than its saved display's work area goes to the primary default, and back when it fits", () => {
  const primary = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const small = { id: 2, bounds: { x: 1920, y: 0, width: 300, height: 590 }, workArea: { x: 1920, y: 0, width: 300, height: 550 } };
  const position = { display: 2, side: "right", x: 8, end: "bottom", y: 8 };
  const at = (size) => glancePlacement({ position, displays: [primary, small], primary, platform: "win32", size });
  for (const size of [{ width: 380, height: 300 }, { width: 250, height: 560 }, { width: 300.6, height: 40 }]) {
    assert.deepEqual(at(size), { bounds: glanceBounds(primary, "win32", size), moved: false, below: false }, `${size.width}x${size.height}`);
  }
  assert.deepEqual(at({ width: 250, height: 300 }), { bounds: { x: 1962, y: 242, width: 250, height: 300 }, moved: true, below: true });
  assert.deepEqual(at({ width: 300, height: 550 }), { bounds: { x: 1920, y: 0, width: 300, height: 550 }, moved: true, below: true }, "a visor as big as the work area still fits");
});

test("on macOS the visor keeps its notch corners only at its default spot", () => {
  const { visor, win } = movableWindow({ platform: "darwin" });
  const h = hand(visor, () => win);
  assert.equal(lastLook(win).attached, true);
  h.start(0, 400);
  h.end(0, 400);
  assert.equal(lastLook(win).attached, false);
  visor.setPosition(null);
  assert.equal(lastLook(win).attached, true);
});

test("without onMoved, or with a broken step, the visor does not move", () => {
  const { visor, win } = movableWindow({ onMoved: null });
  assert.equal(lastLook(win).movable, false);
  assert.equal(visor.drag({ round: lastLook(win).round, gesture: 1, dx: 10, dy: 10, start: true }), false);
  const other = movableWindow();
  const round = lastLook(other.win).round;
  for (const bad of [null, {}, { round, gesture: 1, dx: "1", dy: 0, start: true }, { round, gesture: 1, dx: NaN, dy: 0, start: true }, { round, gesture: 1, dx: 1e9, dy: 0, start: true }, { round, gesture: 0, dx: 1, dy: 0, start: true }, { round, gesture: 1.5, dx: 1, dy: 0, start: true }, { round: round + 1, gesture: 1, dx: 1, dy: 0, start: true }, { dx: 1, dy: 0, start: true }]) assert.equal(other.visor.drag(bad), false);
  assert.deepEqual(other.win.box, { x: 860, y: 8, width: 200, height: 40 });
  assert.equal(other.visor.drag({ round, gesture: 1, dx: 5, dy: 0 }), false, "a step with no start before it does not anchor a new drag");
  assert.deepEqual(other.win.box, { x: 860, y: 8, width: 200, height: 40 });
});

test("a cancel step puts the visor back where it was and saves nothing", () => {
  const saved = [];
  const spot = { display: 1, side: "right", x: 8, end: "top", y: 8 };
  const { visor, win } = movableWindow({ position: spot, onMoved: (p) => saved.push(p) });
  const h = hand(visor, () => win);
  h.start(-300, 200);
  assert.deepEqual(win.box, { x: 1412, y: 208, width: 200, height: 40 });
  assert.equal(h.cancel(-300, 200), true);
  assert.deepEqual(win.box, { x: 1712, y: 8, width: 200, height: 40 });
  assert.equal(h.end(-300, 200), false, "the gesture is over");
  assert.deepEqual(saved, []);
});

test("a late drop after Reset Glance Position saves nothing and leaves the visor at the default", () => {
  const saved = [];
  const { visor, win } = movableWindow({ position: { display: 1, side: "right", x: 8, end: "top", y: 8 }, onMoved: (p) => saved.push(p) });
  const h = hand(visor, () => win);
  h.start(-300, 400);
  h.move(-310, 410);
  visor.setPosition(null);
  assert.deepEqual(win.box, { x: 860, y: 8, width: 200, height: 40 });
  assert.equal(h.move(-320, 420), false);
  assert.equal(h.end(-320, 420), false);
  assert.deepEqual(saved, [], "onMoved is not called for the cancelled gesture");
  assert.deepEqual(win.box, { x: 860, y: 8, width: 200, height: 40 });
});

test("a start still on its way when main cancelled the gesture is turned away", () => {
  const saved = [];
  const { visor, win } = movableWindow({ onMoved: (p) => saved.push(p) });
  const round = lastLook(win).round;
  visor.setPosition(null);
  assert.equal(visor.drag({ round, gesture: 1, dx: 300, dy: 300, start: true, end: false }), false);
  assert.equal(visor.drag({ round, gesture: 1, dx: 300, dy: 300, start: false, end: true }), false);
  assert.deepEqual(win.box, { x: 860, y: 8, width: 200, height: 40 });
  assert.deepEqual(saved, []);
});

test("a screen change, a hidden visor, a stopped page or a new window mid-drag put the visor back at its spot", () => {
  const spot = { display: 1, side: "right", x: 8, end: "top", y: 8 };
  const home = { x: 1712, y: 8, width: 200, height: 40 };
  for (const name of ["display-metrics-changed", "display-added", "display-removed"]) {
    const saved = [];
    const { visor, win, screen } = movableWindow({ position: spot, onMoved: (p) => saved.push(p) });
    const h = hand(visor, () => win);
    h.start(-500, 300);
    screen.emit(name);
    assert.deepEqual(win.box, home, name);
    assert.equal(h.move(-510, 310), false, name);
    assert.equal(h.end(-510, 310), false, name);
    assert.deepEqual(win.box, home, name);
    assert.deepEqual(saved, [], name);
  }
  {
    const { visor, win } = movableWindow({ onMoved: () => assert.fail("no save") });
    const h = hand(visor, () => win);
    h.start(-500, 300);
    win.webContents.emit("render-process-gone", {}, { reason: "crashed" });
    assert.deepEqual(win.box, { x: 860, y: 8, width: 200, height: 40 }, "a stopped page");
    assert.equal(h.end(-500, 300), false);
  }
  {
    const { visor, win } = movableWindow({ position: spot, onMoved: () => assert.fail("no save") });
    const h = hand(visor, () => win);
    h.start(-500, 300);
    visor.hide();
    assert.equal(h.end(-500, 300), false, "a hidden visor");
    visor.render({ entries: [] });
    visor.setSize({ width: 200, height: 40 });
    assert.deepEqual(win.box, home, "it comes back at its spot");
  }
  {
    const saved = [];
    const { visor, win, wins } = movableWindow({ position: spot, onMoved: (p) => saved.push(p) });
    const h = hand(visor, () => win);
    h.start(-500, 300);
    visor.close();
    visor.render({ entries: [] });
    const next = wins.at(-1);
    assert.notEqual(next, win);
    next.webContents.emit("did-finish-load");
    visor.setSize({ width: 200, height: 40 });
    assert.deepEqual(next.box, home, "a new window opens at the saved spot");
    assert.equal(h.end(-500, 300), false);
    assert.deepEqual(saved, []);
    const again = hand(visor, () => next);
    assert.equal(again.start(-1700, 0), true, "a new gesture still drags");
    assert.deepEqual(next.box, { x: 12, y: 8, width: 200, height: 40 });
    assert.equal(again.end(-1700, 0), true);
    assert.deepEqual(saved, [{ display: 1, side: "left", x: 8, end: "top", y: 8 }], "and snaps and saves");
    assert.deepEqual(next.box, { x: 8, y: 8, width: 200, height: 40 });
  }
});

test("a size request that arrives after the hide began does not show the visor again, and the hide still happens", () => {
  const calls = [], timers = [];
  class Fake extends EventEmitter {
    constructor() { super(); this.box = null; this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, executeJavaScript: async () => {}, loadURL() {} }); }
    loadURL() { return Promise.resolve(); }
    isDestroyed() { return false; } setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} destroy() {}
    setBounds(b) { this.box = { ...b }; }
    getBounds() { return { ...this.box }; }
    showInactive() { calls.push("showInactive"); }
    hide() { calls.push("hide"); }
  }
  let made = null;
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const screen = Object.assign(new EventEmitter(), { getPrimaryDisplay: () => display, getAllDisplays: () => [display], getDisplayNearestPoint: () => display });
  const visor = createGlanceWindow({ BrowserWindow: class extends Fake { constructor() { super(); made = this; } }, screen, platform: "win32", preload: "p.cjs", setTimer: (fn) => timers.push(fn) });
  visor.render({ entries: [] });
  assert.equal(visor.setSize({ width: 200, height: 40 }), true);
  assert.deepEqual(calls, ["showInactive"]);
  visor.hide();
  visor.setSize({ width: 380, height: 160 });
  assert.equal(visor.visible(), false);
  assert.deepEqual(calls, ["showInactive"], "the late request does not show the window again");
  for (const fn of timers.splice(0)) fn();
  assert.deepEqual(calls, ["showInactive", "hide"], "the hide still happens after the fade");
  visor.render({ entries: [] });
  assert.equal(visor.setSize({ width: 380, height: 160 }), true);
  assert.deepEqual(calls, ["showInactive", "hide", "showInactive"], "a new render shows it again");
  assert.equal(made.getBounds().width, 380);
  visor.close();
});

test("a visor that shrinks off every display mid-drag, with its drop lost, comes back where it can be reached", () => {
  const saved = [];
  const { visor, win } = movableWindow({ displays: null, onMoved: (p) => saved.push(p) });
  visor.setSize({ width: 380, height: 48 });
  const h = hand(visor, () => win);
  const round = lastLook(win).round;
  h.start(-1132, 300);
  assert.deepEqual(win.box, { x: -362, y: 308, width: 380, height: 48 }, "18 px still on screen");
  visor.setSize({ width: 52, height: 48 });
  assert.deepEqual(win.box, { x: 934, y: 8, width: 52, height: 48 }, "back at the default, not at x -362 with 52 px");
  assert.ok(lastLook(win).round > round, "the page hears the drag is over");
  assert.equal(h.move(-1140, 300), false);
  assert.equal(h.end(-1140, 300), false);
  assert.deepEqual(saved, []);
  const again = hand(visor, () => win);
  assert.equal(again.start(-920, 0), true, "a new gesture still drags");
  assert.equal(again.end(-920, 0), true);
  assert.deepEqual(saved, [{ display: 1, side: "left", x: 8, end: "top", y: 8 }], "and snaps and saves");
  assert.deepEqual(win.box, { x: 8, y: 8, width: 52, height: 48 });
});

test("one step that starts and drops at once snaps and saves", () => {
  const saved = [];
  const { visor, win } = movableWindow({ onMoved: (p) => saved.push(p) });
  const round = lastLook(win).round;
  assert.equal(visor.drag({ round, gesture: 1, dx: -850, dy: 0, start: true, end: true, cancel: false }), true);
  assert.deepEqual(saved, [{ display: 1, side: "left", x: 8, end: "top", y: 8 }]);
  assert.deepEqual(win.box, { x: 8, y: 8, width: 200, height: 40 });
});

test("one step that starts and drops on no display at all puts the visor back and saves nothing", () => {
  const { visor, win } = movableWindow({ onMoved: () => assert.fail("no save") });
  const round = lastLook(win).round;
  assert.equal(visor.drag({ round, gesture: 1, dx: -1200, dy: 300, start: true, end: true, cancel: false }), true);
  assert.deepEqual(win.box, { x: 860, y: 8, width: 200, height: 40 }, "one step left of both displays");
});

test("a drop on no display at all after steps on screen puts the visor back at its spot and saves nothing", () => {
  const saved = [];
  const spot = { display: 1, side: "right", x: 8, end: "top", y: 8 };
  const { visor, win } = movableWindow({ position: spot, onMoved: (p) => saved.push(p) });
  const h = hand(visor, () => win);
  assert.equal(h.start(-400, 300), true);
  assert.equal(h.move(-1000, 300), true);
  assert.deepEqual(win.box, { x: 712, y: 308, width: 200, height: 40 }, "the steps on screen move it");
  assert.equal(h.end(-2100, 300), true);
  assert.deepEqual(win.box, { x: 1712, y: 8, width: 200, height: 40 }, "the drop puts it back at its spot");
  assert.deepEqual(saved, []);
  assert.equal(h.end(-2100, 300), false, "the gesture is over");
  assert.equal(h.start(-300, 0), true, "a new gesture still drags");
  assert.equal(h.end(-300, 0), true);
  assert.equal(saved.length, 1, "and saves");
});

test("a drop partly past a display's edge still snaps into its work area and saves", () => {
  const saved = [];
  const { visor, win } = movableWindow({ onMoved: (p) => saved.push(p) });
  const h = hand(visor, () => win);
  h.start(-900, 0);
  assert.deepEqual(win.box, { x: -40, y: 8, width: 200, height: 40 }, "40 px past the left edge");
  assert.equal(h.end(-900, 500), true);
  assert.deepEqual(saved, [{ display: 1, side: "left", x: 8, end: "bottom", y: 492 }]);
  assert.deepEqual(win.box, { x: 8, y: 508, width: 200, height: 40 });
});

test("isGlanceWindow tells the visor from app windows, so a closed app window opens again on a Dock click", () => {
  const { win } = movableWindow({ platform: "darwin" });
  assert.equal(isGlanceWindow(win), true);
  assert.equal(isGlanceWindow({}), false);
  assert.equal(isGlanceWindow(null), false);
});
