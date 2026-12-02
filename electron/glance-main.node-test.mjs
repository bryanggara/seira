import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { ACT_WAIT_MS, installGlance, isWaylandSession } from "./glance-main.mjs";
import { createGlanceWindow, glanceBounds, glancePlacement } from "./glance-window.mjs";

const ORIGIN = "https://studio.example.com";
const LABELS = Object.fromEntries(["glance", "working", "needsYou", "question", "failed", "finished", "failedLine", "openChat", "deny", "allowOnce", "alwaysAllow", "couldNotSend", "close"].map((k) => [k, k]));
const bot = (id, extra = {}) => ({ botId: id, threadId: `t-${id}`, name: id, avatarUrl: null, color: null, state: "working", line: "Working", startedAt: 1, ask: null, ...extra });
const approval = { kind: "approval", requestId: "r1", title: "Run", detail: "ls", choices: [], canAlways: true };
const feed = (...bots) => ({ version: 1, lang: "en", bots, labels: LABELS });

function world({ wayland = false, hidden = false, focused = false, x11 = false, resolveInset = null } = {}) {
  const log = [], timers = [], handlers = { on: {}, handle: {} };
  const mainFrame = { url: `${ORIGIN}/` };
  const contents = Object.assign(new EventEmitter(), { mainFrame, isLoadingMainFrame: () => false, getURL: () => `${ORIGIN}/x`, send: (channel, payload) => log.push({ channel, payload }) });
  const win = Object.assign(new EventEmitter(), { isDestroyed: () => false, isFocused: () => focused, webContents: contents });
  const visors = [], trays = [], saved = [];
  const visorContents = { mainFrame: { url: "data:text/html" } };
  const fakeVisor = { renders: [], hides: 0, closed: 0, shown: false, sizes: [], contents: () => visorContents, visible: () => fakeVisor.shown,
    render(p) { fakeVisor.renders.push(p); fakeVisor.shown = true; }, hide() { fakeVisor.hides++; fakeVisor.shown = false; }, close() { fakeVisor.closed++; }, setSize(s) { fakeVisor.sizes.push(s); return true; } };
  const fakeTray = { updates: [], destroyed: 0, update(v) { fakeTray.updates.push(v); }, destroy() { fakeTray.destroyed++; }, relabel() {} };
  const prefs = { glanceHidden: () => hidden, setGlanceHidden: (v) => { hidden = v; saved.push(v); } };
  const reveals = [], helpers = [], order = [], visorOptions = [];
  const glance = installGlance({
    ipcMain: { on: (c, f) => { handlers.on[c] = f; }, handle: (c, f) => { handlers.handle[c] = f; } },
    screen: {}, BrowserWindow: class {}, Tray: class {}, Menu: {}, nativeImage: {}, fetch: async () => ({ ok: false }),
    getMainWindow: () => win, prefs, t: (k) => k, revealChat: (target) => reveals.push(target), isWayland: wayland, platform: "linux",
    setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; }, clearTimer: () => {},
    createVisor: (options) => { visorOptions.push(options); visors.push(fakeVisor); return fakeVisor; }, createTray: () => { trays.push(fakeTray); return fakeTray; },
    x11Available: x11, resolveInset, createHelperVisor: (hooks) => { const h = { ...fakeVisor, hooks, closed: 0, renders: [], hides: 0, shown: false, contents: () => null, visible: () => h.shown, setTopInset(n) { order.push(["inset", n]); }, render(p) { order.push(["render"]); h.renders.push(p); h.shown = true; }, hide() { h.hides++; h.shown = false; }, close() { h.closed++; } }; helpers.push(h); return h; },
  });
  const page = { sender: contents, senderFrame: mainFrame };
  const send = (raw, event = page) => handlers.on["glance:feed"](event, raw);
  return { visorOptions, order, helpers, glance, handlers, log, timers, fakeVisor, fakeTray, visors, trays, saved, reveals, page, contents, mainFrame, win, send, visorEvent: { sender: visorContents, senderFrame: visorContents.mainFrame } };
}

test("AC-15 a feed from a subframe, another page or the wrong origin is ignored", () => {
  const w = world();
  w.send(feed(bot("a")), { sender: w.contents, senderFrame: { url: `${ORIGIN}/` } });
  w.send(feed(bot("a")), { sender: {}, senderFrame: w.mainFrame });
  w.send(feed(bot("a")), { sender: w.contents, senderFrame: null });
  const other = { ...w.mainFrame, url: "https://evil.example/" };
  w.send(feed(bot("a")), { sender: w.contents, senderFrame: other });
  assert.equal(w.visors.length, 0);
  w.send({ ...feed(bot("a")), version: 9 });
  assert.equal(w.visors.length, 0);
  w.send(feed(bot("a")));
  assert.equal(w.visors.length, 1);
  assert.equal(w.fakeVisor.renders.at(-1).entries[0].botId, "a");
});

test("a feed from the page draws the visor, and an empty feed hides it", () => {
  const w = world();
  w.send(feed(bot("a", { state: "needs", ask: approval })));
  assert.equal(w.fakeVisor.shown, true);
  w.send(feed());
  assert.ok(w.fakeVisor.hides >= 1);
});

test("AC-06 a visor act is relayed to the page and its answer comes back", async () => {
  const w = world();
  w.send(feed(bot("a", { state: "needs", ask: approval })));
  const act = { kind: "approval", botId: "a", threadId: "t-a", requestId: "r1", choice: "once" };
  const answer = w.handlers.handle["glance-visor:act"](w.visorEvent, act);
  const sent = w.log.find((e) => e.channel === "glance:act");
  assert.deepEqual(sent.payload.act, act);
  w.handlers.on["glance:acted"](w.page, { id: sent.payload.id, ok: true });
  assert.equal(await answer, true);
  const second = w.handlers.handle["glance-visor:act"](w.visorEvent, act);
  const next = w.log.filter((e) => e.channel === "glance:act").at(-1);
  w.handlers.on["glance:acted"](w.page, { id: next.payload.id, ok: false });
  assert.equal(await second, false);
});

test("an answer from another sender does not settle an act", async () => {
  const w = world();
  w.send(feed(bot("a", { state: "needs", ask: approval })));
  const answer = w.handlers.handle["glance-visor:act"](w.visorEvent, { kind: "approval", botId: "a", threadId: "t-a", requestId: "r1", choice: "deny" });
  const sent = w.log.find((e) => e.channel === "glance:act");
  w.handlers.on["glance:acted"]({ sender: {}, senderFrame: w.mainFrame }, { id: sent.payload.id, ok: true });
  w.timers.find((t) => t.ms === ACT_WAIT_MS).fn();
  assert.equal(await answer, false);
});

test("AC-07 a timeout counts as not sent", async () => {
  const w = world();
  w.send(feed(bot("a", { state: "needs", ask: approval })));
  const answer = w.handlers.handle["glance-visor:act"](w.visorEvent, { kind: "approval", botId: "a", threadId: "t-a", requestId: "r1", choice: "deny" });
  w.timers.find((t) => t.ms === ACT_WAIT_MS).fn();
  assert.equal(await answer, false);
});

test("an act from outside the visor, or for something Glance does not show, is refused", async () => {
  const w = world();
  w.send(feed(bot("a", { state: "needs", ask: approval })));
  const act = { kind: "approval", botId: "a", threadId: "t-a", requestId: "r1", choice: "once" };
  assert.equal(await w.handlers.handle["glance-visor:act"](w.page, act), false);
  assert.equal(await w.handlers.handle["glance-visor:act"](w.visorEvent, { ...act, requestId: "old" }), false);
  assert.equal(await w.handlers.handle["glance-visor:act"](w.visorEvent, { ...act, botId: "zzz" }), false);
  assert.equal(w.log.filter((e) => e.channel === "glance:act").length, 0);
});

test("AC-08 open raises the main window on that chat", async () => {
  const w = world();
  w.send(feed(bot("a")));
  const ok = await w.handlers.handle["glance-visor:act"](w.visorEvent, { kind: "open", botId: "a", threadId: "t-a" });
  assert.equal(ok, true);
  assert.deepEqual(w.reveals, [{ botId: "a", threadId: "t-a" }]);
  assert.equal(w.log.filter((e) => e.channel === "glance:act").length, 0);
});

test("a visor size request comes only from the visor", async () => {
  const w = world();
  w.send(feed(bot("a")));
  assert.equal(await w.handlers.handle["glance-visor:size"](w.page, { width: 10, height: 10 }), false);
  assert.equal(await w.handlers.handle["glance-visor:size"](w.visorEvent, { width: 10, height: 10 }), true);
});

test("AC-17 an ask does not open the visor while the main window has focus", () => {
  const focused = world({ focused: true });
  focused.send(feed(bot("a", { state: "needs", ask: approval })));
  assert.equal(focused.fakeVisor.renders.at(-1).openOn, null);
  const away = world();
  away.send(feed(bot("a", { state: "needs", ask: approval })));
  assert.deepEqual(away.fakeVisor.renders.at(-1).openOn, { key: "a\nt-a", id: "r1" });
});

test("AC-12 hiding Glance closes it, saves the choice and keeps reading feeds", () => {
  const w = world();
  w.send(feed(bot("a")));
  w.glance.setHidden(true);
  assert.deepEqual(w.saved, [true]);
  assert.equal(w.fakeVisor.closed, 1);
  w.send(feed(bot("a"), bot("b")));
  assert.equal(w.visors.length, 1);
  assert.equal(w.glance.hidden(), true);
  const restarted = world({ hidden: true });
  restarted.send(feed(bot("a")));
  assert.equal(restarted.visors.length, 0);
});

test("the window's page reads and sets Glance: off closes it, on shows it again without a restart", async () => {
  const w = world();
  w.send(feed(bot("a")));
  assert.deepEqual(await w.handlers.handle["glance:state"](w.page), { on: true });
  assert.deepEqual(await w.handlers.handle["glance:set"](w.page, false), { on: false });
  assert.deepEqual(w.saved, [true]);
  assert.equal(w.fakeVisor.closed, 1);
  assert.deepEqual(await w.handlers.handle["glance:set"](w.page, true), { on: true });
  assert.deepEqual(w.saved, [true, false]);
  assert.equal(w.visors.length, 2, "the visor comes back for the bot still at work");
  assert.equal(w.fakeVisor.shown, true);
});

test("only the window's own main frame reads or sets Glance", async () => {
  const w = world();
  const subframe = { sender: w.contents, senderFrame: { url: `${ORIGIN}/` } };
  await assert.rejects(async () => w.handlers.handle["glance:state"](subframe));
  await assert.rejects(async () => w.handlers.handle["glance:set"](subframe, false));
  await assert.rejects(async () => w.handlers.handle["glance:set"]({ sender: {}, senderFrame: w.mainFrame }, false));
  assert.deepEqual(w.saved, []);
});

test("turning Glance off from the menu or the tray tells the window's page", () => {
  const w = world();
  w.glance.setHidden(true);
  w.glance.setHidden(false);
  assert.deepEqual(w.log.filter((e) => e.channel === "glance:changed").map((e) => e.payload), [{ on: false }, { on: true }]);
});

const PRELOAD = readFileSync(new URL("./preload.cjs", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const LOCAL = "http://127.0.0.1:18799";
function preloadPage(origin, { activation = false } = {}) {
  let bridge;
  const invoked = [], heard = new Map();
  vm.runInNewContext(PRELOAD, {
    process: { platform: "linux", argv: [`--seira-local-origin=${LOCAL}`] },
    location: { origin }, navigator: { userActivation: { isActive: activation } }, TextEncoder, localStorage: { getItem: () => null },
    require: () => ({ webUtils: {}, contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
      ipcRenderer: { on(channel, handler) { heard.set(channel, handler); }, removeListener(channel) { heard.delete(channel); }, send() {}, sendSync: () => undefined,
        invoke: (...args) => { invoked.push(args); return Promise.resolve({ on: args[1] === true }); } } }),
  });
  return { bridge, invoked, tell: (channel, payload) => heard.get(channel)?.({}, payload) };
}

test("a server's page reads Glance but turns it on or off only from the person's click", async () => {
  const remote = preloadPage(ORIGIN);
  await remote.bridge.glance.state();
  await assert.rejects(remote.bridge.glance.set(false), /Choose to turn Glance on or off/);
  await assert.rejects(remote.bridge.glance.set(true), /Choose to turn Glance on or off/);
  assert.deepEqual(remote.invoked, [["glance:state"]], "nothing reaches main without a click");

  const clicked = preloadPage(ORIGIN, { activation: true });
  assert.deepEqual(await clicked.bridge.glance.set(false), { on: false });
  assert.deepEqual(clicked.invoked, [["glance:set", false]]);
});

test("this computer's own page turns Glance on or off directly, and only a real true turns it on", async () => {
  const local = preloadPage(LOCAL);
  await local.bridge.glance.set(false);
  await local.bridge.glance.set(true);
  await local.bridge.glance.set("yes");
  assert.deepEqual(local.invoked, [["glance:set", false], ["glance:set", true], ["glance:set", false]]);
});

test("every page of the window hears Glance change until it stops listening", () => {
  const page = preloadPage(ORIGIN);
  const heard = [];
  const stop = page.bridge.glance.onChange((state) => heard.push({ on: state.on }));
  page.tell("glance:changed", { on: false });
  page.tell("glance:changed", { on: "yes" });
  stop();
  page.tell("glance:changed", { on: true });
  assert.deepEqual(heard, [{ on: false }, { on: false }]);
});

test("AC-11 on Wayland the tray shows and the visor never does", () => {
  const w = world({ wayland: true });
  w.send(feed(bot("a", { state: "needs", ask: approval })));
  assert.equal(w.visors.length, 0);
  assert.equal(w.trays.length, 1);
  assert.equal(w.fakeTray.updates.at(-1).entries[0].botId, "a");
  w.send(feed());
  assert.ok(w.fakeTray.destroyed >= 1);
});

test("isWaylandSession reads the session and the ozone switches", () => {
  assert.equal(isWaylandSession({ platform: "darwin", env: { XDG_SESSION_TYPE: "wayland" } }), false);
  assert.equal(isWaylandSession({ platform: "linux", env: { XDG_SESSION_TYPE: "wayland" } }), true);
  assert.equal(isWaylandSession({ platform: "linux", env: { XDG_SESSION_TYPE: "x11" } }), false);
  assert.equal(isWaylandSession({ platform: "linux", env: { XDG_SESSION_TYPE: "wayland" }, switches: { "ozone-platform": "x11" } }), false);
  assert.equal(isWaylandSession({ platform: "linux", env: {}, switches: { "ozone-platform-hint": "wayland" } }), true);
});

test("AC-01 AC-05 the visor window is a frameless panel that never takes focus and sits at the top centre", () => {
  const made = [], calls = [];
  class Fake extends EventEmitter {
    constructor(options) { super(); made.push(options); this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, executeJavaScript: async () => {}, loadURL() {} }); this.bounds = []; }
    loadURL() { return Promise.resolve(); }
    isDestroyed() { return false; }
    setAlwaysOnTop(...a) { calls.push(["top", ...a]); }
    setVisibleOnAllWorkspaces(...a) { calls.push(["all", ...a]); }
    setBounds(b) { this.bounds.push(b); }
    showInactive() { calls.push(["showInactive"]); }
    show() { calls.push(["show"]); }
    focus() { calls.push(["focus"]); }
    destroy() {}
  }
  const display = { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 30, width: 1920, height: 1050 } };
  const screen = Object.assign(new EventEmitter(), { getPrimaryDisplay: () => display });
  for (const platform of ["linux", "win32", "darwin"]) {
    made.length = 0; calls.length = 0;
    const visor = createGlanceWindow({ BrowserWindow: Fake, screen, platform, preload: "p.cjs" });
    visor.render({ entries: [] });
    const options = made[0];
    assert.equal(options.focusable, false);
    assert.equal(options.transparent, true);
    assert.equal(options.frame, false);
    assert.equal(options.skipTaskbar, true);
    assert.equal(options.webPreferences.sandbox, true);
    assert.equal(options.type, platform === "darwin" ? "panel" : undefined);
    assert.deepEqual(calls.find((c) => c[0] === "top"), ["top", true, "screen-saver"]);
    assert.equal(visor.setSize({ width: 200, height: 40 }), true);
    assert.ok(calls.some((c) => c[0] === "showInactive"));
    assert.ok(!calls.some((c) => c[0] === "focus" || c[0] === "show"));
    assert.equal(visor.setSize({ width: 0, height: 40 }), false);
    assert.equal(visor.setSize({ width: 9999, height: 40 }), false);
    visor.close();
  }
  assert.deepEqual(glanceBounds(display, "darwin", { width: 200, height: 40 }), { x: 860, y: 0, width: 200, height: 40 });
  assert.deepEqual(glanceBounds(display, "win32", { width: 200, height: 40 }), { x: 860, y: 38, width: 200, height: 40 });
});

test("AC-01 on Wayland with an X11 display the visor shows from the helper and the tray stays away", () => {
  const w = world({ wayland: true, x11: true });
  w.send(feed(bot("a")));
  assert.equal(w.helpers.length, 1);
  assert.equal(w.helpers[0].renders.at(-1).entries[0].botId, "a");
  assert.equal(w.trays.length, 0);
  assert.equal(w.visors.length, 0);
});

test("AC-03 on Wayland without an X11 display the tray shows and the helper never starts", () => {
  const w = world({ wayland: true, x11: false });
  w.send(feed(bot("a")));
  assert.equal(w.helpers.length, 0);
  assert.equal(w.trays.length, 1);
});

test("AC-04 after three helper failures the tray shows for the rest of the run", () => {
  const w = world({ wayland: true, x11: true });
  w.send(feed(bot("a")));
  w.helpers[0].hooks.onFail();
  assert.equal(w.helpers.length, 2);
  assert.equal(w.trays.length, 0);
  w.helpers[1].hooks.onFail();
  assert.equal(w.helpers.length, 3);
  w.helpers[2].hooks.onFail();
  assert.equal(w.helpers.length, 3);
  assert.equal(w.trays.length, 1);
  assert.equal(w.fakeTray.updates.length >= 1, true);
});

test("AC-05 an act from the helper gets the same checks as an act from the local visor", async () => {
  const w = world({ wayland: true, x11: true });
  w.send(feed(bot("a", { state: "needs", ask: { ...approval, detail: "" } })));
  const act = w.helpers[0].hooks.onAct;
  const once = { kind: "approval", botId: "a", threadId: "t-a", requestId: "r1", choice: "once" };
  assert.equal(await act(once), false);
  assert.equal(await act({ ...once, choice: "always" }), false);
  assert.equal(await act({ ...once, requestId: "old", choice: "deny" }), false);
  assert.equal(await act("junk"), false);
  assert.equal(w.log.filter((e) => e.channel === "glance:act").length, 0);
  const w2 = world({ wayland: true, x11: true });
  w2.send(feed(bot("a", { state: "needs", ask: approval })));
  const answer = w2.helpers[0].hooks.onAct(once);
  const sent = w2.log.find((e) => e.channel === "glance:act");
  assert.deepEqual(sent.payload.act, once);
  w2.handlers.on["glance:acted"](w2.page, { id: sent.payload.id, ok: true });
  assert.equal(await answer, true);
  assert.equal(await w2.helpers[0].hooks.onAct({ kind: "open", botId: "a", threadId: "t-a" }), true);
  assert.deepEqual(w2.reveals, [{ botId: "a", threadId: "t-a" }]);
});

test("a page that stands in for the helper through the visor channel is refused", async () => {
  const w = world({ wayland: true, x11: true });
  w.send(feed(bot("a")));
  assert.equal(await w.handlers.handle["glance-visor:act"](w.visorEvent, { kind: "open", botId: "a", threadId: "t-a" }), false);
  assert.equal(await w.handlers.handle["glance-visor:size"](w.visorEvent, { width: 10, height: 10 }), false);
});

test("AC-08 turning Glance off or leaving closes the helper", () => {
  const w = world({ wayland: true, x11: true });
  w.send(feed(bot("a")));
  w.glance.setHidden(true);
  assert.equal(w.helpers[0].closed, 1);
  const w2 = world({ wayland: true, x11: true });
  w2.send(feed(bot("a")));
  w2.glance.destroy();
  assert.equal(w2.helpers[0].closed, 1);
});

test("glanceBounds honours a top inset when the work area is wrong, and never double-counts a real one", () => {
  const size = { width: 200, height: 40 };
  const wrong = { bounds: { x: 0, y: 0, width: 1920, height: 1200 }, workArea: { x: 0, y: 0, width: 1920, height: 1200 } };
  assert.equal(glanceBounds(wrong, "linux", size, 35).y, 43);
  assert.equal(glanceBounds(wrong, "linux", size, 0).y, 8);
  assert.equal(glanceBounds(wrong, "linux", size).y, 8);
  const real = { bounds: wrong.bounds, workArea: { x: 0, y: 30, width: 1920, height: 1170 } };
  assert.equal(glanceBounds(real, "linux", size, 35).y, 43);
  assert.equal(glanceBounds(real, "linux", size, 10).y, 38);
  assert.equal(glanceBounds(wrong, "darwin", size, 35).y, 0);
});

test("setTopInset re-places a live visor, and a getter is read on every placement", () => {
  const sets = [];
  class Fake extends EventEmitter {
    constructor() { super(); this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, executeJavaScript: async () => {}, loadURL() {} }); }
    loadURL() { return Promise.resolve(); }
    isDestroyed() { return false; } setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} showInactive() {} destroy() {}
    setBounds(b) { sets.push(b); }
  }
  const display = { bounds: { x: 0, y: 0, width: 1920, height: 1200 }, workArea: { x: 0, y: 0, width: 1920, height: 1200 } };
  const screen = Object.assign(new EventEmitter(), { getPrimaryDisplay: () => display });
  const visor = createGlanceWindow({ BrowserWindow: Fake, screen, platform: "linux", preload: "p.cjs" });
  visor.render({ entries: [] });
  visor.setSize({ width: 200, height: 40 });
  assert.equal(sets.at(-1).y, 8);
  visor.setTopInset(35);
  assert.equal(sets.at(-1).y, 43);
  visor.close();
  let inset = 20;
  const dynamic = createGlanceWindow({ BrowserWindow: Fake, screen, platform: "linux", preload: "p.cjs", topInset: () => inset });
  dynamic.render({ entries: [] });
  dynamic.setSize({ width: 200, height: 40 });
  assert.equal(sets.at(-1).y, 28);
  inset = 40;
  dynamic.setSize({ width: 210, height: 40 });
  assert.equal(sets.at(-1).y, 48);
  dynamic.close();
});

const settle = () => new Promise((r) => setImmediate(r));

test("on Wayland with the helper the inset is resolved first and sent before the render, and again after hide then show", async () => {
  let calls = 0, answer = 35;
  const w = world({ wayland: true, x11: true, resolveInset: async () => { calls++; return answer; } });
  w.send(feed(bot("a", { state: "needs", ask: approval })));
  assert.equal(w.helpers.length, 1);
  assert.equal(w.helpers[0].renders.length, 0);
  await settle();
  assert.deepEqual(w.order, [["inset", 35], ["render"]]);
  assert.equal(calls, 1);
  w.send(feed(bot("a", { state: "needs", ask: approval, line: "More" })));
  await settle();
  assert.equal(calls, 1);
  w.send(feed());
  assert.equal(w.helpers[0].hides, 1);
  const before = w.order.length;
  answer = 50;
  w.send(feed(bot("a", { state: "needs", ask: approval })));
  await settle();
  assert.equal(calls, 2);
  assert.deepEqual(w.order.slice(before), [["inset", 50], ["render"]]);
});

test("without a resolver the visor draws at once", () => {
  const w = world({ wayland: true, x11: true });
  w.send(feed(bot("a")));
  assert.equal(w.helpers[0].renders.length, 1);
});

test("a resolver that rejects still draws, keeps the last good inset, and probes again on the next show", async () => {
  const answers = [35, "reject"];
  let calls = 0;
  const w = world({ wayland: true, x11: true, resolveInset: async () => { calls++; const next = answers.shift(); if (next === "reject") throw new Error("x"); return next ?? 35; } });
  const shown = () => feed(bot("a", { state: "needs", ask: approval }));
  w.send(shown());
  await settle();
  w.send(feed());
  w.order.length = 0;
  w.send(shown());
  await settle();
  assert.deepEqual(w.order, [["inset", 35], ["render"]]);
  w.send(feed());
  w.order.length = 0;
  w.send(shown());
  await settle();
  assert.equal(calls, 3);
  assert.deepEqual(w.order, [["inset", 35], ["render"]]);
});

test("in the X11-only path the visor reads the resolved inset through its getter", async () => {
  const w = world({ resolveInset: async () => 35 });
  w.send(feed(bot("a", { state: "needs", ask: approval })));
  assert.equal(w.visors.length, 1);
  await settle();
  assert.equal(w.visorOptions[0].topInset(), 35);
  assert.equal(w.fakeVisor.renders.length, 1);
});

test("a probe that was started before a hide is discarded, and the next show probes again", async () => {
  const pending = [];
  const w = world({ wayland: true, x11: true, resolveInset: () => new Promise((resolve) => pending.push(resolve)) });
  const shown = () => feed(bot("a", { state: "needs", ask: approval }));
  w.send(shown());
  await settle();
  assert.equal(pending.length, 1);
  w.send(feed());
  w.send(shown());
  await settle();
  assert.equal(pending.length, 2);
  pending[0](10);
  await settle();
  assert.deepEqual(w.order, []);
  assert.equal(pending.length, 2);
  pending[1](50);
  await settle();
  assert.deepEqual(w.order, [["inset", 50], ["render"]]);
});

test("a failed probe draws with the last good value, keeps the last good value and probes again on the next show", async () => {
  const answers = [null, 35, null];
  let calls = 0;
  const w = world({ wayland: true, x11: true, resolveInset: async () => { calls++; return answers.shift(); } });
  const shown = () => feed(bot("a", { state: "needs", ask: approval }));
  w.send(shown());
  await settle();
  assert.deepEqual(w.order, [["inset", 0], ["render"]]);
  w.send(feed());
  w.order.length = 0;
  w.send(shown());
  await settle();
  assert.equal(calls, 2);
  assert.deepEqual(w.order, [["inset", 35], ["render"]]);
  w.send(feed());
  w.order.length = 0;
  w.send(shown());
  await settle();
  assert.equal(calls, 3);
  assert.deepEqual(w.order, [["inset", 35], ["render"]]);
});

test("a failed probe does not probe again while the visor stays up", async () => {
  let calls = 0;
  const w = world({ wayland: true, x11: true, resolveInset: async () => { calls++; return null; } });
  w.send(feed(bot("a", { state: "needs", ask: approval })));
  await settle();
  w.send(feed(bot("a", { state: "needs", ask: approval, line: "More" })));
  await settle();
  assert.equal(calls, 1);
  assert.equal(w.helpers[0].renders.length, 2);
});

function linuxWindow(options = {}) {
  const sets = [];
  class Fake extends EventEmitter {
    constructor() { super(); this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, executeJavaScript: async () => {}, loadURL() {} }); }
    loadURL() { return Promise.resolve(); }
    isDestroyed() { return false; } setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} showInactive() {} destroy() {}
    setBounds(b) { sets.push(b); }
  }
  const display = { bounds: { x: 0, y: 0, width: 1920, height: 1200 }, workArea: { x: 0, y: 0, width: 1920, height: 1200 } };
  const screen = Object.assign(new EventEmitter(), { getPrimaryDisplay: () => display });
  const visor = createGlanceWindow({ BrowserWindow: Fake, screen, platform: "linux", preload: "p.cjs", ...options });
  visor.render({ entries: [] });
  return { sets, screen, visor };
}

test("a grown visor sits at y 43 under a 35 px inset, given as a number or a getter", () => {
  for (const topInset of [35, () => 35]) {
    const { sets, visor } = linuxWindow({ topInset });
    visor.setSize({ width: 380, height: 160 });
    assert.deepEqual(sets.at(-1), { x: 770, y: 43, width: 380, height: 160 });
    visor.close();
  }
});

test("growing first and setting the inset after keeps the height and moves to y 43", () => {
  const { sets, visor } = linuxWindow();
  visor.setSize({ width: 380, height: 160 });
  assert.equal(sets.at(-1).y, 8);
  visor.setTopInset(35);
  assert.deepEqual(sets.at(-1), { x: 770, y: 43, width: 380, height: 160 });
  visor.close();
});

test("a display change after growing keeps y 43", () => {
  const { sets, screen, visor } = linuxWindow({ topInset: 35 });
  visor.setSize({ width: 380, height: 160 });
  screen.emit("display-metrics-changed");
  assert.deepEqual(sets.at(-1), { x: 770, y: 43, width: 380, height: 160 });
  visor.close();
});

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

test("installGlance hands the saved spot to the visor, takes drags only from the visor, saves drops and resets", () => {
  const w = world();
  let spot = { display: 1, side: "left", x: 8, end: "top", y: 8 };
  const saved = [], resets = [];
  w.glance.destroy();
  const handlers = { on: {}, handle: {} }, options = [];
  const fake = { drags: [], contents: () => w.visorEvent.sender, visible: () => true, render() {}, hide() {}, close() {}, setSize: () => true, drag(r) { fake.drags.push(r); return true; }, setPosition(p) { resets.push(p); } };
  let changes = 0;
  const glance = installGlance({
    ipcMain: { on: (c, f) => { handlers.on[c] = f; }, handle: (c, f) => { handlers.handle[c] = f; } },
    screen: {}, BrowserWindow: class {}, Tray: class {}, Menu: {}, nativeImage: {}, fetch: async () => ({ ok: false }),
    getMainWindow: () => w.win, t: (k) => k, revealChat: () => {}, platform: "win32", onPositionChange: () => changes++,
    prefs: { glanceHidden: () => false, setGlanceHidden() {}, glancePosition: () => spot, setGlancePosition: (p) => { spot = p; saved.push(p); } },
    setTimer: () => ({}), clearTimer: () => {}, createVisor: (o) => { options.push(o); return fake; },
  });
  handlers.on["glance:feed"](w.page, feed(bot("a")));
  assert.deepEqual(options[0].position, { display: 1, side: "left", x: 8, end: "top", y: 8 });
  assert.equal(glance.positioned(), true);
  assert.equal(handlers.handle["glance-visor:drag"]({ sender: {}, senderFrame: {} }, { dx: 1, dy: 1 }), false);
  assert.equal(handlers.handle["glance-visor:drag"](w.visorEvent, { dx: 1, dy: 1, start: true }), true);
  assert.deepEqual(fake.drags, [{ dx: 1, dy: 1, start: true }]);
  options[0].onMoved({ display: 1, side: "right", x: 8, end: "bottom", y: 8 });
  assert.deepEqual(saved.at(-1), { display: 1, side: "right", x: 8, end: "bottom", y: 8 });
  assert.equal(changes, 1, "the View menu hears the visor moved");
  glance.resetPosition();
  assert.equal(saved.at(-1), null);
  assert.deepEqual(resets, [null]);
  assert.equal(glance.positioned(), false);
  assert.equal(changes, 2);
});
