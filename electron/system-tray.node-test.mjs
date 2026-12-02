import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createSystemTray } from "./system-tray.mjs";

function world(glance) {
  const menus = [];
  class Tray extends EventEmitter {
    isDestroyed() { return false; }
    destroy() {}
    setToolTip() {}
    setContextMenu(menu) { menus.push(menu); }
  }
  const tray = createSystemTray({
    Tray, Menu: { buildFromTemplate: (template) => template }, nativeImage: { createFromPath: () => ({ resize: () => ({}) }) },
    iconPath: "icon.png", getWindow: () => null, onQuit: () => {}, glance, t: (key) => key,
  });
  return { tray, menus };
}
const labels = (menu) => menu.map((row) => row.type === "separator" ? "-" : row.label);

test("while Glance is off the tray menu has Show Glance, and it turns Glance back on", () => {
  let hidden = true, shown = 0;
  const w = world({ hidden: () => hidden, show: () => { shown++; hidden = false; } });
  assert.deepEqual(labels(w.menus.at(-1)), ["native.tray.open", "native.tray.showGlance", "-", "native.tray.quit"]);
  w.menus.at(-1)[1].click();
  assert.equal(shown, 1);
  w.tray.relabel();
  assert.deepEqual(labels(w.menus.at(-1)), ["native.tray.open", "-", "native.tray.quit"]);
});

test("without Glance the tray menu is unchanged", () => {
  const w = world(null);
  assert.deepEqual(labels(w.menus.at(-1)), ["native.tray.open", "-", "native.tray.quit"]);
});
