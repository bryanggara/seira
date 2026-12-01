import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { codexGuestConfigClosed, codexHomeHasInstructions } from "./codex-guest.ts";

const closedFeatures = { shell_tool: false, unified_exec: false, view_image: false, hooks: false, memories: false, apps: false };

describe("codexGuestConfigClosed", () => {
  it("passes a config that took every closer and runs only the mounted servers", () => {
    expect(codexGuestConfigClosed({ features: closedFeatures, notify: [], mcp_servers: { agents: { command: "node" }, files: { enabled: false } } }, new Set(["agents"]))).toBe(true);
    expect(codexGuestConfigClosed({ features: closedFeatures }, new Set())).toBe(true);
  });

  it("refuses this computer's own hooks, memories, apps, notify command or MCP server", () => {
    for (const feature of ["hooks", "memories", "apps"]) {
      expect(codexGuestConfigClosed({ features: { ...closedFeatures, [feature]: true } }, new Set()), feature).toBe(false);
    }
    expect(codexGuestConfigClosed({ features: closedFeatures, notify: ["say", "done"] }, new Set())).toBe(false);
    expect(codexGuestConfigClosed({ features: closedFeatures, mcp_servers: { files: { command: "npx" } } }, new Set(["agents"]))).toBe(false);
    expect(codexGuestConfigClosed({ features: closedFeatures, mcp_servers: null }, new Set())).toBe(false);
    expect(codexGuestConfigClosed({ features: { ...closedFeatures, shell_tool: true } }, new Set())).toBe(false);
  });
});

describe("codexHomeHasInstructions", () => {
  const homes: string[] = [];
  const home = () => {
    const dir = mkdtempSync(join(tmpdir(), "codex-guest-home-"));
    homes.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("finds the instructions Codex reads into every turn from its home folder", () => {
    const codexHome = home();
    expect(codexHomeHasInstructions({ CODEX_HOME: codexHome })).toBe(false);
    writeFileSync(join(codexHome, "AGENTS.md"), "  \n");
    expect(codexHomeHasInstructions({ CODEX_HOME: codexHome })).toBe(false);
    writeFileSync(join(codexHome, "AGENTS.override.md"), "Owner notes.\n");
    expect(codexHomeHasInstructions({ CODEX_HOME: codexHome })).toBe(true);
  });

  it("looks in the home folder's .codex without CODEX_HOME", () => {
    const userHome = home();
    mkdirSync(join(userHome, ".codex"));
    writeFileSync(join(userHome, ".codex", "AGENTS.md"), "Owner notes.\n");
    expect(codexHomeHasInstructions({ HOME: userHome, USERPROFILE: userHome })).toBe(true);
  });
});
