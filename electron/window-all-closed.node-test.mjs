import assert from "node:assert/strict";
import test from "node:test";

import { createAllWindowsClosedQuit } from "./window-all-closed.mjs";

function harness({ platform = "linux", windows = [], stayOpen } = {}) {
  const listeners = new Map();
  const app = {
    on: (event, fn) => listeners.set(event, fn),
    quit: () => app.quitCalls.push(1),
    quitCalls: [],
  };
  const quit = createAllWindowsClosedQuit({ app, platform, allWindows: () => windows, stayOpen });
  return { app, quit, windows, emit: (event, ...args) => listeners.get(event)?.(...args) };
}

test("an empty window set during startup does not quit", () => {
  const { app, emit } = harness();
  emit("window-all-closed");
  assert.equal(app.quitCalls.length, 0);
});

test("a drain that fired during startup still quits once startup settles", () => {
  const { app, quit, emit } = harness();
  // The splash fallback destroyed the only window mid-boot: the gated event will not fire again.
  emit("window-all-closed");
  quit.settleStartup();
  assert.equal(app.quitCalls.length, 1);
});

test("startup that settles with a live window stays up, then quits on the last close", () => {
  const windows = [{}];
  const { app, quit, emit } = harness({ windows });
  quit.settleStartup();
  assert.equal(app.quitCalls.length, 0);
  windows.length = 0;
  emit("window-all-closed");
  assert.equal(app.quitCalls.length, 1);
});

test("macOS never quits on the window drain, before or after startup", () => {
  const { app, quit, emit } = harness({ platform: "darwin" });
  emit("window-all-closed");
  quit.settleStartup();
  emit("window-all-closed");
  assert.equal(app.quitCalls.length, 0);
});

test("a boot drained mid-startup recovers into the main window instead of exiting (#2028)", () => {
  const windows = [];
  const { app, quit, emit } = harness({ windows });
  // The splash fallback destroyed the only window; boot is still running.
  emit("window-all-closed");
  assert.equal(app.quitCalls.length, 0);
  windows.push({});
  quit.settleStartup();
  assert.equal(app.quitCalls.length, 0);
  windows.length = 0;
  emit("window-all-closed");
  assert.equal(app.quitCalls.length, 1);
});

function closable() {
  const handlers = [];
  return { once: (event, fn) => handlers.push([event, fn]), close: () => handlers.filter(([event]) => event === "closed").forEach(([, fn]) => fn()) };
}

test("the last person window closing quits even while a hidden visor keeps window-all-closed from firing", () => {
  const person = closable();
  const windows = [person];
  const { app, quit, emit } = harness({ windows });
  emit("browser-window-created", {}, person);
  quit.settleStartup();
  assert.equal(app.quitCalls.length, 0);
  windows.length = 0;
  person.close();
  assert.equal(app.quitCalls.length, 1);
});

test("a person window closing while another stays open does not quit", () => {
  const first = closable();
  const second = closable();
  const windows = [first, second];
  const { app, quit, emit } = harness({ windows });
  emit("browser-window-created", {}, first);
  quit.settleStartup();
  windows.splice(0, 1);
  first.close();
  assert.equal(app.quitCalls.length, 0);
});

test("the last person window closing does not quit while the app stays open for lending", () => {
  const person = closable();
  const windows = [person];
  const { app, quit, emit } = harness({ windows, stayOpen: () => true });
  emit("browser-window-created", {}, person);
  quit.settleStartup();
  windows.length = 0;
  person.close();
  assert.equal(app.quitCalls.length, 0);
});

test("a window that closes during startup does not quit", () => {
  const splash = closable();
  const { app, emit } = harness();
  emit("browser-window-created", {}, splash);
  splash.close();
  assert.equal(app.quitCalls.length, 0);
});

test("macOS never quits when its last window closes", () => {
  const person = closable();
  const { app, quit, emit } = harness({ platform: "darwin" });
  emit("browser-window-created", {}, person);
  quit.settleStartup();
  person.close();
  assert.equal(app.quitCalls.length, 0);
});
