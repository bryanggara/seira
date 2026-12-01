import assert from "node:assert/strict";
import test from "node:test";

import { SHUTDOWN_MESSAGE, stopUtilityProcess } from "./utility-stop.mjs";

function fake({ postThrows = false, exitOn = null } = {}) {
  const calls = [];
  let exit;
  const exited = new Promise((resolve) => { exit = resolve; });
  const proc = {
    postMessage(message) {
      calls.push(["post", message]);
      if (postThrows) throw new Error("channel closed");
      if (exitOn === "post") setTimeout(exit, 5);
    },
    kill() {
      calls.push(["kill"]);
      if (exitOn === "kill") setTimeout(exit, 5);
    },
  };
  return { proc, exited, calls };
}

test("sends the shutdown message first and does not kill a process that exits in time", async () => {
  const { proc, exited, calls } = fake({ exitOn: "post" });
  assert.equal(await stopUtilityProcess(proc, exited, 500, 50), true);
  assert.deepEqual(calls, [["post", SHUTDOWN_MESSAGE]]);
  assert.equal(SHUTDOWN_MESSAGE.type, "seira:shutdown");
});

test("kills a process that does not exit within the timeout", async () => {
  const { proc, exited, calls } = fake({ exitOn: "kill" });
  assert.equal(await stopUtilityProcess(proc, exited, 30, 500), true);
  assert.deepEqual(calls, [["post", SHUTDOWN_MESSAGE], ["kill"]]);
});

test("returns false when the process outlasts the kill", async () => {
  const { proc, exited, calls } = fake();
  assert.equal(await stopUtilityProcess(proc, exited, 20, 20), false);
  assert.deepEqual(calls.map((call) => call[0]), ["post", "kill"]);
});

test("kills at once when the message cannot be posted", async () => {
  const { proc, exited, calls } = fake({ postThrows: true, exitOn: "kill" });
  const started = Date.now();
  assert.equal(await stopUtilityProcess(proc, exited, 5_000, 500), true);
  assert.ok(Date.now() - started < 1_000);
  assert.deepEqual(calls.map((call) => call[0]), ["post", "kill"]);
});
