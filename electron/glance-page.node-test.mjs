import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import vm from "node:vm";
import { GLANCE_DRAG_PX, GLANCE_PAGE_CSP, GLANCE_PAGE_SCRIPT, GLANCE_TIMING, glancePageHtml } from "./glance-page.mjs";
import { createGlanceWindow } from "./glance-window.mjs";

class Node {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.handlers = {}; this.className = ""; this.textContent = ""; this.disabled = false; this.style = { setProperty() {}, backgroundImage: "" }; this.parent = null; const set = new Set(); this.classList = { add: (c) => set.add(c), remove: (c) => set.delete(c), contains: (c) => set.has(c) }; }
  getBoundingClientRect() { const width = this.widths?.[this.attrs["data-level"]] ?? 100; return { left: 0, top: 0, right: width, bottom: 40, width, height: 40 }; }
  get scrollHeight() { return this.cut && this.className === "detail" ? 400 : 100; }
  get clientHeight() { return 100; }
  get scrollWidth() { return 100; }
  get clientWidth() { return 100; }
  get firstChild() { return this.children[0] ?? null; }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  removeChild(child) { this.children = this.children.filter((c) => c !== child); }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  addEventListener(type, fn) { (this.handlers[type] ??= []).push(fn); }
  fire(type, event = {}) { for (const fn of this.handlers[type] ?? []) fn({ type, ...event }); }
  setPointerCapture(id) { this.captured = id; }
  hasPointerCapture(id) { return this.captured === id; }
  releasePointerCapture(id) { if (this.captured !== id) return; this.captured = null; this.fire("lostpointercapture", { pointerId: id }); }
  contains(node) { for (let n = node; n; n = n.parent) if (n === this) return true; return false; }
  closest(selector) { const tags = selector.split(",").map((t) => t.trim()); for (let n = this; n; n = n.parent) if (tags.includes(n.tag)) return n; return null; }
  all() { return [this, ...this.children.flatMap((c) => c.all())]; }
  text() { return this.textContent + this.children.map((c) => c.text()).join(" "); }
}

function world({ cut = false, widths = null } = {}) {
  const timers = [];
  const calls = { size: [], act: [], drag: [] };
  const link = { main: null };
  const visor = Object.assign(new Node("div"), { widths });
  const html = new Node("html");
  let clock = 0, answer = true;
  // Hit testing as the browser does it: the window is the visor's size, and its corners round off at 18 px.
  const elementFromPoint = (x, y) => {
    const box = visor.getBoundingClientRect(), r = 18;
    if (x < box.left || x > box.right || y < box.top || y > box.bottom) return null;
    const cx = Math.min(Math.max(x, box.left + r), box.right - r), cy = Math.min(Math.max(y, box.top + r), box.bottom - r);
    return Math.hypot(x - cx, y - cy) <= r ? (visor.firstChild ?? visor) : html;
  };
  const sandbox = {
    document: { body: new Node("body"), elementFromPoint, getElementById: () => visor, createElement: (tag) => Object.assign(new Node(tag), { cut }), createElementNS: (_ns, tag) => new Node(tag) },
    matchMedia: () => ({ matches: false }),
    setTimeout: (fn, ms) => { const timer = { fn, at: clock + ms, dead: false }; timers.push(timer); return timer; },
    clearTimeout: (timer) => { if (timer) timer.dead = true; },
    Promise,
  };
  sandbox.window = sandbox;
  sandbox.glance = { size: async (s) => { calls.size.push(s); return link.main ? link.main.setSize(s) : true; }, act: async (a) => { calls.act.push(a); return answer; }, drag: async (d) => { calls.drag.push(d); return link.main ? link.main.drag(d) : true; } };
  vm.createContext(sandbox);
  vm.runInContext(`${GLANCE_PAGE_SCRIPT};this.render = render; this.fadeOut = fadeOut;`, sandbox);
  const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
  const advance = async (ms) => {
    const end = clock + ms;
    while (clock < end) {
      clock = Math.min(end, clock + 10);
      for (const timer of timers.filter((t) => !t.dead && t.at <= clock)) { timer.dead = true; timer.fn(); await flush(); }
    }
    await flush();
  };
  const labels = Object.fromEntries(["glance", "working", "needsYou", "question", "failed", "finished", "failedLine", "openChat", "deny", "allowOnce", "alwaysAllow", "couldNotSend", "close"].map((k) => [k, k === "finished" ? "{name} finished" : k]));
  const entry = (id, extra = {}) => ({ key: `${id}\nt`, botId: id, threadId: "t", name: id, color: null, state: "working", line: `${id} line`, ask: null, avatar: null, ...extra });
  const view = (entries, extra = {}) => ({ entries, done: null, openOn: null, labels, attached: false, ...extra });
  return { sandbox, visor, calls, link, advance, flush, entry, view, setAnswer: (v) => { answer = v; }, render: async (v) => { sandbox.render(v); await flush(); }, buttons: () => visor.all().filter((n) => n.tag === "button").map((n) => n.text()) };
}

const approvalAsk = (detail, canAlways = true) => ({ kind: "approval", requestId: "r1", title: "Run it", detail, choices: [], canAlways });

test("the page script parses and the CSP has no network source", () => {
  assert.doesNotThrow(() => new vm.Script(GLANCE_PAGE_SCRIPT));
  assert.match(GLANCE_PAGE_CSP, /default-src 'none'/);
  assert.doesNotMatch(GLANCE_PAGE_CSP, /https?:|connect-src|\*|ws:/);
  assert.match(glancePageHtml(), /Content-Security-Policy/);
});

test("the script never writes markup and never shows a count", () => {
  assert.doesNotMatch(GLANCE_PAGE_SCRIPT, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
  assert.doesNotMatch(GLANCE_PAGE_SCRIPT, /badge|["']\+["']/i);
});

test("AC-14 reduced motion turns every animation and transition off", () => {
  const html = glancePageHtml();
  const block = /@media \(prefers-reduced-motion: reduce\)\{([^]*?)\}\}/.exec(html)[1];
  assert.match(block, /animation:none!important/);
  assert.match(block, /transition:none!important/);
});

test("AC-01 compact shows eyes and at most four avatars with no text count", async () => {
  const w = world();
  await w.render(w.view(Array.from({ length: 6 }, (_, i) => w.entry(`b${i}`))));
  assert.equal(w.visor.attrs["data-level"], "compact");
  assert.equal(w.visor.all().filter((n) => n.className.startsWith("av")).length, 4);
  assert.doesNotMatch(w.visor.text(), /\+|\d/);
  assert.ok(w.visor.classList.contains("in"));
  assert.equal(w.calls.size.length, 1);
});

test("AC-03 a pointer resting 200 ms peeks one line, and leaving folds it", async () => {
  const w = world();
  await w.render(w.view([w.entry("felix", { line: "Searching the web" })]));
  w.visor.fire("pointerenter");
  await w.advance(GLANCE_TIMING.peekMs - 1);
  assert.equal(w.visor.attrs["data-level"], "compact");
  await w.advance(GLANCE_TIMING.peekMs + GLANCE_TIMING.fadeMs);
  assert.equal(w.visor.attrs["data-level"], "peek");
  assert.match(w.visor.text(), /felix/);
  assert.match(w.visor.text(), /Searching the web/);
  w.visor.fire("pointerleave");
  await w.advance(GLANCE_TIMING.fadeMs + 10);
  assert.equal(w.visor.attrs["data-level"], "compact");
});

test("AC-04 a click opens the card of the top-priority bot; AC-09 Close and the 1 s leave fold it", async () => {
  const w = world();
  await w.render(w.view([w.entry("a", { state: "failed", line: "It broke" }), w.entry("b")]));
  w.visor.fire("click");
  await w.advance(GLANCE_TIMING.fadeMs + 10);
  assert.equal(w.visor.attrs["data-level"], "open");
  assert.match(w.visor.text(), /It broke/);
  assert.ok(w.buttons().some((t) => t.trim() === "openChat"));
  const close = w.visor.all().find((n) => n.attrs["aria-label"] === "close");
  close.fire("click");
  await w.advance(GLANCE_TIMING.fadeMs + 10);
  assert.equal(w.visor.attrs["data-level"], "compact");
  w.visor.fire("click");
  await w.advance(GLANCE_TIMING.fadeMs + 10);
  w.visor.fire("pointerenter");
  w.visor.fire("pointerleave");
  await w.advance(GLANCE_TIMING.leaveMs - 1);
  assert.equal(w.visor.attrs["data-level"], "open");
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  assert.equal(w.visor.attrs["data-level"], "compact");
});

test("AC-05 AC-10 an ask opens by itself and stays open after the pointer leaves", async () => {
  const w = world();
  const bot = w.entry("a", { state: "needs", ask: approvalAsk("ls -la") });
  await w.render(w.view([bot], { openOn: { key: bot.key, id: "r1" } }));
  assert.equal(w.visor.attrs["data-level"], "open");
  w.visor.fire("pointerenter");
  w.visor.fire("pointerleave");
  await w.advance(GLANCE_TIMING.leaveMs * 3);
  assert.equal(w.visor.attrs["data-level"], "open");
});

test("an approval card shows the detail whole and offers Allow only when the detail is not empty", async () => {
  const w = world();
  const command = "pnpm db:migrate --env staging && echo done";
  const withDetail = w.entry("a", { state: "needs", ask: approvalAsk(command) });
  await w.render(w.view([withDetail], { openOn: { key: withDetail.key, id: "r1" } }));
  assert.equal(w.visor.all().find((n) => n.className === "detail").textContent, command);
  assert.deepEqual(w.buttons().map((t) => t.trim()).filter((t) => /deny|allowOnce|alwaysAllow|openChat/.test(t)), ["deny", "allowOnce", "alwaysAllow", "openChat"]);
  const bare = w.entry("b", { state: "needs", ask: { ...approvalAsk(""), requestId: "r2" } });
  await w.render(w.view([bare], { openOn: { key: bare.key, id: "r2" } }));
  await w.advance(GLANCE_TIMING.fadeMs + 10);
  assert.equal(w.visor.all().some((n) => n.className === "detail"), false);
  assert.deepEqual(w.buttons().map((t) => t.trim()).filter((t) => /deny|allowOnce|alwaysAllow|openChat/.test(t)), ["deny", "openChat"]);
});

test("AC-18 Allow hides while the detail needs scrolling to be read whole", async () => {
  const w = world({ cut: true });
  const bot = w.entry("a", { state: "needs", ask: approvalAsk("echo ok\n".repeat(40)) });
  await w.render(w.view([bot], { openOn: { key: bot.key, id: "r1" } }));
  assert.equal(w.visor.all().some((n) => n.className === "detail"), true);
  assert.deepEqual(w.buttons().map((t) => t.trim()).filter((t) => /deny|allowOnce|alwaysAllow|openChat/.test(t)), ["deny", "openChat"]);
});

test("peek and compact never show the detail", async () => {
  const w = world();
  const bot = w.entry("a", { state: "needs", line: "Wants to run a command", ask: approvalAsk("rm -rf build") });
  await w.render(w.view([bot]));
  assert.doesNotMatch(w.visor.text(), /rm -rf/);
  w.visor.fire("pointerenter");
  await w.advance(GLANCE_TIMING.peekMs + GLANCE_TIMING.fadeMs + 10);
  assert.equal(w.visor.attrs["data-level"], "peek");
  assert.doesNotMatch(w.visor.text(), /rm -rf/);
});

test("AC-06 a choice sends the act; AC-07 a failed answer keeps the card and shows the error", async () => {
  const w = world();
  const bot = w.entry("a", { state: "needs", ask: approvalAsk("ls") });
  await w.render(w.view([bot], { openOn: { key: bot.key, id: "r1" } }));
  const allow = w.visor.all().find((n) => n.tag === "button" && n.textContent === "allowOnce");
  w.setAnswer(true);
  allow.fire("click");
  await w.flush();
  assert.deepEqual(JSON.parse(JSON.stringify(w.calls.act.at(-1))), { kind: "approval", botId: "a", threadId: "t", requestId: "r1", choice: "once" });
  assert.doesNotMatch(w.visor.text(), /couldNotSend/);
  const again = w.visor.all().find((n) => n.tag === "button" && n.textContent === "deny");
  w.setAnswer(false);
  again.fire("click");
  await w.flush();
  assert.equal(w.visor.attrs["data-level"], "open");
  assert.match(w.visor.text(), /couldNotSend/);
  assert.ok(w.buttons().some((t) => t.trim() === "openChat"));
});

test("a question shows one button per choice, or only Open chat without choices", async () => {
  const w = world();
  const q = (choices) => w.entry("q", { state: "question", ask: { kind: "question", requestId: "r", title: "Which time", detail: "", choices, canAlways: false } });
  const withChoices = q([{ id: "a", label: "Tue" }, { id: "b", label: "Wed" }]);
  await w.render(w.view([withChoices], { openOn: { key: withChoices.key, id: "r" } }));
  assert.deepEqual(w.buttons().map((t) => t.trim()).filter((t) => ["Tue", "Wed", "openChat", "deny"].includes(t)), ["Tue", "Wed", "openChat"]);
  const bare = q([]);
  await w.render(w.view([bare], { openOn: { key: bare.key, id: "r2" } }));
  await w.advance(GLANCE_TIMING.fadeMs + 10);
  assert.deepEqual(w.buttons().map((t) => t.trim()).filter((t) => ["Tue", "Wed", "openChat"].includes(t)), ["openChat"]);
});

test("AC-08 Open chat sends an open act and folds the card", async () => {
  const w = world();
  const bot = w.entry("a", { state: "failed" });
  await w.render(w.view([bot]));
  w.visor.fire("click");
  await w.advance(GLANCE_TIMING.fadeMs + 10);
  w.visor.all().find((n) => n.tag === "button" && n.textContent === "openChat").fire("click");
  await w.advance(GLANCE_TIMING.fadeMs + 10);
  assert.deepEqual(JSON.parse(JSON.stringify(w.calls.act.at(-1))), { kind: "open", botId: "a", threadId: "t" });
  assert.equal(w.visor.attrs["data-level"], "compact");
});

test("the done line says the finished words", async () => {
  const w = world();
  const done = w.entry("felix", { state: "done", line: "" });
  await w.render(w.view([done], { done: done.key }));
  assert.equal(w.visor.attrs["data-level"], "line");
  assert.match(w.visor.text(), /felix finished/);
});

test("a minimized visor shows only the eyes in a small labelled button, and a click asks to restore it", async () => {
  const w = world();
  await w.render(w.view([w.entry("a")], { mini: { label: "Restore Glance" } }));
  assert.equal(w.visor.attrs["data-level"], "mini");
  const buttons = w.visor.all().filter((n) => n.tag === "button");
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].attrs["aria-label"], "Restore Glance");
  assert.equal(buttons[0].attrs.title, "Restore Glance");
  assert.ok(!w.visor.text().includes("a line"), "no bot line while minimized");
  w.visor.fire("pointerenter");
  await w.advance(GLANCE_TIMING.peekMs + 20);
  assert.equal(w.visor.attrs["data-level"], "mini", "hover does not peek");
  w.visor.fire("click");
  await w.flush();
  assert.deepEqual(JSON.parse(JSON.stringify(w.calls.act)), [{ kind: "restore" }]);
  await w.render(w.view([w.entry("a")]));
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  assert.equal(w.visor.attrs["data-level"], "compact", "restored, it is the usual visor again");
});

test("a question that arrives while minimized waits, and shows once the visor is restored", async () => {
  const w = world();
  const ask = { kind: "question", requestId: "q1", title: "Which one?", choices: [], canAlways: false };
  const asking = w.entry("a", { state: "question", ask });
  await w.render(w.view([asking], { mini: { label: "Restore Glance" }, openOn: { key: asking.key, id: "q1" } }));
  assert.equal(w.visor.attrs["data-level"], "mini");
  await w.render(w.view([asking], { openOn: { key: asking.key, id: "q1" } }));
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  assert.equal(w.visor.attrs["data-level"], "open");
  assert.ok(w.visor.text().includes("Which one?"));
});

// A working card open before Minimize, then an ask for that bot while minimized, as the visor gets it from main.
async function openThenMinimizeWithAsk(w, extra = {}) {
  const working = w.entry("a", { line: "Working on it" });
  await w.render(w.view([working]));
  w.visor.fire("click");
  await w.advance(GLANCE_TIMING.fadeMs + 10);
  assert.equal(w.visor.attrs["data-level"], "open");
  const asking = w.entry("a", { state: "question", ask: { kind: "question", requestId: "q1", title: "Which one?", choices: [], canAlways: false } });
  await w.render(w.view([asking], { mini: { label: "Restore Glance" }, ...extra }));
  await w.advance(GLANCE_TIMING.fadeMs + 10);
  assert.equal(w.visor.attrs["data-level"], "mini");
  return asking;
}

test("Restore while the main window has focus shows the compact visor, not a card left open before Minimize", async () => {
  const w = world();
  const asking = await openThenMinimizeWithAsk(w);
  await w.render(w.view([asking]));
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  assert.equal(w.visor.attrs["data-level"], "compact");
  assert.ok(!w.visor.text().includes("Which one?"));
});

test("Restore while the main window is out of focus opens the ask by itself", async () => {
  const w = world();
  const asking = await openThenMinimizeWithAsk(w, { openOn: { key: "a\nt", id: "q1" } });
  await w.render(w.view([asking], { openOn: { key: asking.key, id: "q1" } }));
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  assert.equal(w.visor.attrs["data-level"], "open");
  assert.ok(w.visor.text().includes("Which one?"));
});

test("after a Restore with the main window focused, the ask opens once that window loses focus", async () => {
  const w = world();
  const asking = await openThenMinimizeWithAsk(w);
  await w.render(w.view([asking]));
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  assert.equal(w.visor.attrs["data-level"], "compact");
  await w.render(w.view([asking], { openOn: { key: asking.key, id: "q1" } }));
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  assert.equal(w.visor.attrs["data-level"], "open");
  assert.ok(w.visor.text().includes("Which one?"));
});

// `client`: where the pointer is in the visor's window; by default the middle of a 100 x 40 visor.
const INSIDE = Object.freeze({ clientX: 50, clientY: 20 });
const press = (w, x, y, extra = {}) => w.visor.fire("pointerdown", { pointerId: 1, button: 0, screenX: x, screenY: y, ...INSIDE, target: w.visor, ...extra });
const move = (w, x, y) => w.visor.fire("pointermove", { pointerId: 1, screenX: x, screenY: y, ...INSIDE });
// The browser releases a capture by itself after pointerup and then fires lostpointercapture.
const release = (w, x, y, client = INSIDE) => { w.visor.fire("pointerup", { pointerId: 1, screenX: x, screenY: y, ...client }); if (w.visor.captured === 1) { w.visor.captured = null; w.visor.fire("lostpointercapture", { pointerId: 1 }); } };
// Off the visor the page hears the pointer only while the visor holds it.
const outside = (w, type, x, y) => { if (w.visor.captured === 1) (type === "up" ? release : move)(w, x, y); };
const steps = (w) => JSON.parse(JSON.stringify(w.calls.drag));
const step = (dx, dy, extra = {}) => ({ round: 3, gesture: 1, dx, dy, start: false, end: false, cancel: false, ...extra });

test("a press that moves drags the visor by how far the pointer moved, and the drop ends it", async () => {
  const w = world();
  await w.render(w.view([w.entry("a")], { movable: true, round: 3 }));
  press(w, 100, 100);
  move(w, 100 + GLANCE_DRAG_PX - 1, 100);
  await w.flush();
  assert.deepEqual(w.calls.drag, [], "a tiny move is still a click");
  move(w, 130, 90);
  move(w, 160, 80);
  release(w, 160, 80);
  await w.flush();
  assert.deepEqual(steps(w), [step(30, -10, { start: true }), step(60, -20), step(60, -20, { end: true })]);
  assert.equal(w.visor.classList.contains("dragging"), false);
});

test("a press the visor can drag takes the pointer at once, and a move under 4 px sends nothing", async () => {
  const w = world();
  await w.render(w.view([w.entry("a")], { movable: true, round: 3 }));
  press(w, 100, 100);
  assert.equal(w.visor.captured, 1, "the visor holds the pointer from the press");
  move(w, 103, 97);
  release(w, 103, 97);
  await w.flush();
  assert.deepEqual(w.calls.drag, []);
  assert.equal(w.visor.captured, null);
});

test("the drop is where the pointer was released, and the capture lost after it cancels nothing", async () => {
  const w = world();
  await w.render(w.view([w.entry("a")], { movable: true, round: 3 }));
  press(w, 100, 100);
  move(w, 120, 103);
  release(w, 125, 107);
  await w.flush();
  assert.deepEqual(steps(w), [step(20, 3, { start: true }), step(25, 7, { end: true })]);
});

test("the minimized pill is not dragged: a press and move on it send nothing, and its click still restores", async () => {
  const w = world();
  await w.render(w.view([w.entry("a")], { movable: true, round: 3, mini: { label: "Restore Glance" } }));
  const pill = w.visor.all().find((n) => n.tag === "button");
  press(w, 100, 100, { target: pill });
  move(w, 140, 100);
  release(w, 140, 100);
  w.visor.fire("click");
  await w.flush();
  assert.deepEqual(w.calls.drag, []);
  assert.deepEqual(JSON.parse(JSON.stringify(w.calls.act)), [{ kind: "restore" }]);
});

test("a press that passes 4 px only at the release still drags in one step and opens no card", async () => {
  const w = world();
  await w.render(w.view([w.entry("a")], { movable: true, round: 3 }));
  press(w, 100, 100);
  move(w, 103, 100);
  release(w, 110, 100);
  w.visor.fire("click");
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  assert.deepEqual(steps(w), [step(10, 0, { start: true, end: true })]);
  assert.equal(w.visor.attrs["data-level"], "compact", "the click after the drop is swallowed");
  press(w, 110, 100);
  release(w, 113, 103);
  w.visor.fire("click");
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  assert.equal(w.calls.drag.length, 1, "a release under 4 px sends nothing");
  assert.equal(w.visor.attrs["data-level"], "open", "and is a plain click");
});

test("the grabbing cursor wins over the pointer cursor of every level while dragging", () => {
  const html = glancePageHtml();
  const pointer = html.indexOf("#visor[data-level=compact],#visor[data-level=peek],#visor[data-level=line],#visor[data-level=mini]{cursor:pointer}");
  const grabbing = html.indexOf("#visor.dragging{cursor:grabbing}");
  assert.ok(pointer >= 0 && grabbing >= 0);
  assert.ok(grabbing > pointer, "same specificity, so the later rule wins");
});

test("a release under 4 px just off the visor's edge opens no card and sends no drag; one just inside does", async () => {
  const w = world();
  await w.render(w.view([w.entry("a")], { movable: true, round: 3 }));
  press(w, 101, 100, { clientX: 1, clientY: 20 });
  release(w, 98, 100, { clientX: -2, clientY: 20 });
  w.visor.fire("click");
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  assert.equal(w.visor.attrs["data-level"], "compact", "the click after a release off the visor is swallowed");
  assert.deepEqual(w.calls.drag, []);
  press(w, 101, 100, { clientX: 1, clientY: 20 });
  release(w, 103, 100, { clientX: 3, clientY: 20 });
  w.visor.fire("click");
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  assert.equal(w.visor.attrs["data-level"], "open", "a release still on the visor is a plain click");
  assert.deepEqual(w.calls.drag, []);
});

test("a release under 4 px on the transparent part of a rounded corner opens no card; one inside the curve does", async () => {
  const w = world();
  await w.render(w.view([w.entry("a")], { movable: true, round: 3 }));
  press(w, 106, 106, { clientX: 6, clientY: 6 });
  release(w, 104, 106, { clientX: 4, clientY: 6 });
  w.visor.fire("click");
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  assert.equal(w.visor.attrs["data-level"], "compact", "inside the box but outside the curve is off the visor");
  assert.deepEqual(w.calls.drag, []);
  press(w, 106, 106, { clientX: 6, clientY: 6 });
  release(w, 108, 108, { clientX: 8, clientY: 8 });
  w.visor.fire("click");
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  assert.equal(w.visor.attrs["data-level"], "open", "a release inside the curve is a plain click");
  assert.deepEqual(w.calls.drag, []);
});

/** The page wired to a real visor window on one 1920 px display, so a resize moves the window the way main does. */
function onDisplay(w) {
  let win = null;
  class Fake extends EventEmitter {
    constructor() {
      super();
      win = this;
      this.box = null;
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, executeJavaScript: async (code) => vm.runInContext(code, w.sandbox) });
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
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const screen = Object.assign(new EventEmitter(), { getPrimaryDisplay: () => display, getAllDisplays: () => [display], getDisplayNearestPoint: () => display });
  const main = createGlanceWindow({ BrowserWindow: Fake, screen, platform: "win32", preload: "p.cjs", onMoved: () => {} });
  w.link.main = main;
  return { main, win: () => win };
}

test("a press just before or as the peek widens the visor keeps it as it is, so the drag starts where it was pressed", async () => {
  for (const pressAt of [GLANCE_TIMING.peekMs - 10, GLANCE_TIMING.peekMs + 10]) {
    const w = world({ widths: { compact: 100, peek: 380 } });
    const { main, win } = onDisplay(w);
    main.render(w.view([w.entry("a")]));
    win().webContents.emit("did-finish-load");
    await w.flush();
    const home = win().getBounds();
    assert.equal(home.width, 100, `${pressAt} ms`);
    w.visor.fire("pointerenter");
    await w.advance(pressAt);
    press(w, 500, 20);
    await w.advance(GLANCE_TIMING.peekMs + GLANCE_TIMING.fadeMs);
    move(w, 506, 20);
    await w.flush();
    assert.equal(win().getBounds().x, home.x + 6, `${pressAt} ms: the visor moves as far as the pointer did`);
    release(w, 506, 20);
    w.visor.fire("click");
    await w.advance(GLANCE_TIMING.peekMs + GLANCE_TIMING.fadeMs + 20);
    assert.equal(w.visor.attrs["data-level"], "peek", `${pressAt} ms: after the drop a resting pointer peeks again`);
    main.close();
  }
});

test("a press while the peek is folding keeps the visor wide until the drop, then folds it and peeks again", async () => {
  const w = world({ widths: { compact: 100, peek: 380 } });
  const { main, win } = onDisplay(w);
  main.render(w.view([w.entry("a")]));
  win().webContents.emit("did-finish-load");
  await w.flush();
  w.visor.fire("pointerenter");
  await w.advance(GLANCE_TIMING.peekMs + GLANCE_TIMING.fadeMs + 20);
  assert.equal(w.visor.attrs["data-level"], "peek");
  const wide = win().getBounds();
  assert.equal(wide.width, 380);
  const sized = w.calls.size.length;
  w.visor.fire("pointerleave");
  w.visor.fire("pointerenter");
  await w.advance(10);
  press(w, 500, 20);
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  move(w, 506, 20);
  await w.flush();
  assert.equal(win().getBounds().x, wide.x + 6, "the visor moves as far as the pointer did");
  assert.equal(win().getBounds().width, 380, "and keeps the size it had at the press");
  assert.equal(w.calls.size.length, sized, "no resize is sent while the button is down");
  assert.equal(w.visor.attrs["data-level"], "peek");
  assert.ok(w.visor.classList.contains("in"), "the visor stays shown while it is held");
  release(w, 506, 20);
  w.visor.fire("click");
  await w.advance(GLANCE_TIMING.fadeMs + 10);
  assert.equal(w.visor.attrs["data-level"], "compact", "after the drop the fold it held back takes effect");
  assert.equal(win().getBounds().width, 100);
  await w.advance(GLANCE_TIMING.peekMs + GLANCE_TIMING.fadeMs);
  assert.equal(w.visor.attrs["data-level"], "peek", "and a resting pointer peeks again");
  assert.equal(win().getBounds().width, 380);
  main.close();
});

test("a new view during a drag paints nothing and sends no size until the drop", async () => {
  const w = world({ widths: { compact: 100, line: 380 } });
  await w.render(w.view([w.entry("a")], { movable: true, round: 3 }));
  const sized = w.calls.size.length;
  press(w, 100, 100);
  move(w, 120, 100);
  await w.render(w.view([w.entry("a", { state: "done" })], { movable: true, round: 3, done: "a\nt" }));
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  assert.equal(w.visor.attrs["data-level"], "compact");
  assert.ok(w.visor.classList.contains("in"));
  assert.equal(w.calls.size.length, sized);
  move(w, 130, 100);
  release(w, 130, 100);
  w.visor.fire("click");
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  assert.equal(w.visor.attrs["data-level"], "line", "the view that came during the drag shows after it");
  assert.equal(w.calls.size.length, sized + 1);
  assert.deepEqual({ ...w.calls.size.at(-1) }, { width: 380, height: 40 });
});

/** A visor on the simulated display, pressed and dragged 20 px, with a done line held back by the drag; `order` lists the IPC sent. */
async function heldDrag() {
  const w = world({ widths: { compact: 100, line: 380 } });
  const { main, win } = onDisplay(w);
  const order = [], { size, drag } = w.sandbox.glance;
  w.sandbox.glance.size = (s) => { order.push("size"); return size(s); };
  w.sandbox.glance.drag = (d) => { order.push(d.end ? "drop" : d.cancel ? "cancel" : "step"); return drag(d); };
  main.render(w.view([w.entry("a")]));
  win().webContents.emit("did-finish-load");
  await w.flush();
  const home = win().getBounds();
  press(w, 500, 20);
  move(w, 520, 20);
  await w.flush();
  assert.equal(win().getBounds().x, home.x + 20);
  main.render(w.view([w.entry("a", { state: "done" })], { done: "a\nt" }));
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  assert.equal(w.visor.attrs["data-level"], "compact", "the done line waits for the drop");
  return { w, main, win, order, home };
}

test("hiding the visor mid-drag ends the press and drops the view held for it, so the release paints nothing and it stays hidden", async () => {
  const { w, main, order } = await heldDrag();
  const sent = order.length;
  main.hide();
  await w.flush();
  const captured = w.visor.captured, dragging = w.visor.classList.contains("dragging");
  move(w, 540, 20);
  release(w, 540, 20);
  w.visor.fire("click");
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  assert.deepEqual(order.slice(sent), [], "no drag step and no resize after the hide");
  assert.equal(w.visor.attrs["data-level"], "compact", "the held view is not painted");
  assert.equal(w.visor.classList.contains("in"), false);
  assert.equal(main.visible(), false, "the visor stays hidden");
  assert.equal(captured, null, "the hide lets the pointer go before the release");
  assert.equal(dragging, false);
  main.close();
});

test("without a hide, the drop sends its last step and then paints the view held during the drag", async () => {
  const { w, main, win, order } = await heldDrag();
  const sent = order.length;
  move(w, 540, 20);
  release(w, 540, 20);
  w.visor.fire("click");
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  assert.deepEqual(order.slice(sent), ["step", "drop", "size"], "the resize comes after the drop");
  assert.equal(w.visor.attrs["data-level"], "line");
  assert.equal(win().getBounds().width, 380);
  assert.equal(main.visible(), true);
  main.close();
});

test("a release that reaches the page before its fade does not show the hidden visor again, whether the fade comes before the repaint or during its resize", async () => {
  for (const when of ["before the repaint", "during the resize"]) {
    const { w, main, win, order } = await heldDrag();
    const contents = win().webContents, run = contents.executeJavaScript, late = [];
    contents.executeJavaScript = async (code) => { if (code === "fadeOut()") late.push(code); else return run(code); };
    let answer;
    const gate = new Promise((resolve) => { answer = resolve; });
    const size = w.sandbox.glance.size;
    w.sandbox.glance.size = async (s) => { const accepted = await size(s); await gate; return accepted; };
    const width = win().getBounds().width, sent = order.length;
    main.hide();
    move(w, 540, 20);
    release(w, 540, 20);
    w.visor.fire("click");
    await w.flush();
    if (when === "during the resize") {
      await w.advance(GLANCE_TIMING.fadeMs + 20);
      assert.ok(order.slice(sent).includes("size"), `${when}: the page painted the held view before its fade arrived`);
      assert.equal(main.visible(), false, `${when}: main does not show the window for the late resize`);
    }
    assert.deepEqual(late, ["fadeOut()"], when);
    vm.runInContext(late[0], w.sandbox);
    answer();
    await w.advance(GLANCE_TIMING.fadeMs + 20);
    if (when === "before the repaint") {
      assert.ok(!order.slice(sent).includes("size"), `${when}: the fade calls the repaint off`);
      assert.equal(win().getBounds().width, width, `${when}: the hidden window keeps its size`);
    }
    assert.equal(w.visor.classList.contains("in"), false, `${when}: the visor does not fade back in`);
    assert.equal(main.visible(), false, `${when}: the visor stays hidden`);
    main.close();
  }
});

test("a card's leave timer or the peek timer that fires after a hide repaints nothing, and new activity of the same size shows the visor again", async () => {
  for (const timer of ["leave", "peek"]) {
    const w = world({ widths: { compact: 100, open: 300, peek: 380 } });
    const { main, win } = onDisplay(w);
    main.render(w.view([w.entry("a")]));
    win().webContents.emit("did-finish-load");
    await w.flush();
    w.visor.fire("pointerenter");
    if (timer === "leave") {
      w.visor.fire("click");
      await w.advance(GLANCE_TIMING.fadeMs + 10);
      assert.equal(w.visor.attrs["data-level"], "open", timer);
      w.visor.fire("pointerleave");
    }
    main.hide();
    await w.flush();
    const sent = w.calls.size.length;
    await w.advance(GLANCE_TIMING.leaveMs + GLANCE_TIMING.peekMs + GLANCE_TIMING.fadeMs);
    assert.deepEqual(w.calls.size.slice(sent), [], `${timer}: the timer repaints nothing after the hide`);
    assert.equal(main.visible(), false, timer);
    main.render(w.view([w.entry("b")]));
    await w.advance(GLANCE_TIMING.fadeMs + 20);
    assert.deepEqual(JSON.parse(JSON.stringify(w.calls.size.slice(sent))), [{ width: 100, height: 40 }], `${timer}: the new view asks for its size`);
    assert.equal(main.visible(), true, `${timer}: new activity shows the visor again`);
    assert.equal(w.visor.classList.contains("in"), true, timer);
    main.close();
  }
});

test("after a hide mid-drag and a new render, a new press drags as usual", async () => {
  const { w, main, win, order } = await heldDrag();
  main.hide();
  await w.flush();
  release(w, 540, 20);
  w.visor.fire("click");
  main.render(w.view([w.entry("b")]));
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  assert.equal(main.visible(), true, "a new render shows the visor again");
  assert.equal(w.visor.attrs["data-level"], "compact");
  const back = win().getBounds(), sent = order.length;
  press(w, 500, 20);
  move(w, 506, 20);
  await w.flush();
  assert.equal(win().getBounds().x, back.x + 6, "the new drag moves the window as far as the pointer");
  release(w, 506, 20);
  w.visor.fire("click");
  await w.flush();
  assert.deepEqual(order.slice(sent), ["step", "drop"]);
  assert.equal(w.visor.attrs["data-level"], "compact", "the click that ends it opens no card");
  main.close();
});

test("a pointercancel, or losing the pointer before the release, puts the visor back", async () => {
  for (const lose of [(w) => w.visor.fire("pointercancel", { pointerId: 1 }), (w) => w.visor.releasePointerCapture(1)]) {
    const w = world();
    await w.render(w.view([w.entry("a")], { movable: true, round: 3 }));
    press(w, 100, 100);
    move(w, 140, 100);
    lose(w);
    move(w, 180, 100);
    release(w, 180, 100);
    await w.flush();
    assert.deepEqual(steps(w), [step(40, 0, { start: true }), step(40, 0, { cancel: true })]);
    assert.equal(w.visor.classList.contains("dragging"), false);
  }
});

test("a release off the visor ends the press, opens no card and leaves no drag behind", async () => {
  const w = world();
  await w.render(w.view([w.entry("a")], { movable: true, round: 3 }));
  press(w, 100, 100);
  outside(w, "move", 300, 300);
  outside(w, "up", 300, 300);
  // With the pointer held, the click after the release lands on the visor.
  if (w.visor.captured === null) w.visor.fire("click");
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  const sent = w.calls.drag.length;
  move(w, 110, 110);
  await w.flush();
  assert.equal(w.calls.drag.length, sent, "a pointer back over the visor with no button down does not drag it");
  assert.equal(w.visor.classList.contains("dragging"), false);
  assert.equal(w.visor.attrs["data-level"], "compact");
});

test("a new round from main ends the press on the page too", async () => {
  const w = world();
  await w.render(w.view([w.entry("a")], { movable: true, round: 3 }));
  press(w, 100, 100);
  move(w, 140, 100);
  await w.render(w.view([w.entry("a")], { movable: true, round: 4 }));
  assert.equal(w.visor.classList.contains("dragging"), false);
  assert.equal(w.visor.captured, null);
  move(w, 180, 100);
  release(w, 180, 100);
  w.visor.fire("click");
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  assert.deepEqual(steps(w), [step(40, 0, { start: true })]);
  assert.equal(w.visor.attrs["data-level"], "compact", "the click that ends it still opens no card");
});

test("the click that ends a drag does not open the card, and the next click does", async () => {
  const w = world();
  await w.render(w.view([w.entry("a")], { movable: true }));
  press(w, 0, 0);
  move(w, 40, 0);
  release(w, 40, 0);
  w.visor.fire("click");
  await w.flush();
  assert.equal(w.visor.attrs["data-level"], "compact");
  press(w, 40, 0);
  release(w, 40, 0);
  w.visor.fire("click");
  await w.advance(GLANCE_TIMING.fadeMs + 20);
  assert.equal(w.visor.attrs["data-level"], "open");
});

test("a press on a button, with another button, or while the visor cannot move never drags", async () => {
  const w = world();
  await w.render(w.view([w.entry("a")], { movable: true }));
  const button = { closest: (selector) => (selector.includes("button") ? {} : null) };
  press(w, 0, 0, { target: button });
  move(w, 50, 50);
  press(w, 0, 0, { button: 2 });
  move(w, 50, 50);
  await w.render(w.view([w.entry("a")], { movable: false }));
  press(w, 0, 0);
  move(w, 50, 50);
  await w.flush();
  assert.deepEqual(w.calls.drag, []);
  assert.equal(w.visor.captured, undefined);
});

test("on an open approval card the buttons and the command text never take the pointer and still work", async () => {
  const w = world();
  const bot = w.entry("a", { state: "needs", ask: approvalAsk("ls -la") });
  await w.render(w.view([bot], { openOn: { key: bot.key, id: "r1" }, movable: true, round: 3 }));
  const detail = w.visor.all().find((n) => n.className === "detail");
  press(w, 10, 10, { target: detail });
  assert.equal(w.visor.captured, undefined, "the command text can still be selected");
  release(w, 10, 10);
  const deny = w.visor.all().find((n) => n.tag === "button" && n.text().trim() === "deny");
  press(w, 10, 10, { target: deny });
  assert.equal(w.visor.captured, undefined, "the click stays on the button");
  release(w, 10, 10);
  deny.fire("click");
  await w.flush();
  assert.equal(w.calls.act.length, 1, "Deny was sent");
  assert.deepEqual(w.calls.drag, []);
});

test("a visor kept at the bottom grows upwards, and one moved off the notch loses its attached corners", async () => {
  const w = world();
  await w.render(w.view([w.entry("a")], { below: true }));
  assert.equal(w.sandbox.document.body.className, "below");
  await w.render(w.view([w.entry("a")], { attached: true }));
  assert.equal(w.sandbox.document.body.className, "attached");
  assert.match(glancePageHtml(), /body\.below #visor\{top:auto;bottom:0/);
});
