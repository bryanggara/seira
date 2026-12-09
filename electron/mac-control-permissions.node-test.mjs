import assert from "node:assert/strict";
import test from "node:test";

import { macControlPermissions } from "./mac-control-permissions.mjs";

function fakes({ trusted = false, screen = "denied", requested = { accessibility: true, screenRecording: true } } = {}) {
  const calls = [];
  return {
    calls,
    sdk: { requestMacOSPermissions: () => { calls.push("request"); return requested; } },
    systemPreferences: {
      isTrustedAccessibilityClient: (prompt) => { calls.push(["trusted", prompt]); return trusted; },
      getMediaAccessStatus: (media) => { calls.push(["status", media]); return screen; },
    },
  };
}

test("a launch only reads the grants and never asks macOS, so no permission dialog opens", () => {
  const f = fakes();
  assert.deepEqual(macControlPermissions({ ask: false, sdk: f.sdk, systemPreferences: f.systemPreferences }), { accessibility: false, screenRecording: false });
  assert.deepEqual(f.calls, [["trusted", false], ["status", "screen"]]);
});

test("a launch with both grants already given reports them", () => {
  const f = fakes({ trusted: true, screen: "granted" });
  assert.deepEqual(macControlPermissions({ ask: false, sdk: f.sdk, systemPreferences: f.systemPreferences }), { accessibility: true, screenRecording: true });
  assert.ok(!f.calls.includes("request"));
});

test("when the person turns computer control on, macOS is asked", () => {
  const f = fakes({ requested: { accessibility: true, screenRecording: false } });
  assert.deepEqual(macControlPermissions({ ask: true, sdk: f.sdk, systemPreferences: f.systemPreferences }), { accessibility: true, screenRecording: false });
  assert.deepEqual(f.calls, ["request"]);
});
