// The versions the app installs and updates its own engine copies to (npm into tools/npm, the vendors' own builds into
// tools/standalone, Antigravity's runtime into tools/antigravity-acp). An npm engine follows npm's `latest` tag: Install
// gives the newest release, and the updater moves an older copy up to it. A new copy replaces the old one only after it
// answers `--version` (and, for an ACP engine, `initialize`), so a broken release keeps the working copy. A standalone
// build stays at its pinned version, because each archive and executable is checked against a SHA-256 taken by hand.
import { ANTIGRAVITY_RELEASE_VERSION } from "./drivers/antigravity-release.ts";
import { CURSOR_STANDALONE } from "./drivers/acp/cursor-release.ts";
import { MISTRAL_VIBE_STANDALONE } from "./drivers/acp/mistral-vibe-release.ts";
import { OPENCODE_STANDALONE } from "./drivers/acp/opencode-release.ts";

/** npm's `latest` tag, resolved when Install or the updater runs. */
export const LATEST = "latest";

export interface EngineVersionPin {
  /** The version Install gives and the updater moves to, or LATEST. */
  target: string;
  /** The oldest version this release's driver is known to work with. A copy below it is retried sooner after a failed
   * update. */
  minimum: string;
  /** The arguments that start the engine's ACP server: a new copy must answer `initialize` there before it replaces one. */
  acp?: readonly string[];
  /** npm packages earlier releases installed this engine as, into the app's npm folder; the app's own build replaces them. */
  formerNpm?: readonly string[];
}

export const ENGINE_VERSIONS: Readonly<Record<string, EngineVersionPin>> = {
  claudeAgent: { target: LATEST, minimum: "2.1.267" },
  codex: { target: LATEST, minimum: "0.146.0" },
  geminiAgent: { target: LATEST, minimum: "0.67.0", acp: ["--acp"] },
  kimiAgent: { target: LATEST, minimum: "2.4.1", acp: ["acp"] },
  clineAgent: { target: LATEST, minimum: "3.0.70", acp: ["--acp", "--auto-approve", "false"] },
  copilotAgent: { target: LATEST, minimum: "1.0.103", acp: ["--acp", "--stdio"] },
  commandCodeAgent: { target: LATEST, minimum: "1.88.4", acp: ["acp"] },
  piAgent: { target: LATEST, minimum: "1.5.0" },
  ompAgent: { target: LATEST, minimum: "18.13.1", acp: ["acp"] },
  mistralVibeAgent: { target: MISTRAL_VIBE_STANDALONE.version, minimum: "3.1.1" },
  minimax: { target: LATEST, minimum: "1.0.28" },
  deepseekAgent: { target: LATEST, minimum: "0.2.1-rc.2", acp: ["--profile", "acp"] },
  opencodeGo: { target: OPENCODE_STANDALONE.version, minimum: "1.19.4", acp: ["acp"], formerNpm: ["opencode-ai"] },
  cursorAgent: { target: CURSOR_STANDALONE.version, minimum: CURSOR_STANDALONE.version },
  antigravityAgent: { target: ANTIGRAVITY_RELEASE_VERSION, minimum: ANTIGRAVITY_RELEASE_VERSION },
};

/** The exact npm version Install asks for; undefined follows npm's `latest` tag. */
export function pinnedNpmVersion(driverKind: string): string | undefined {
  const target = ENGINE_VERSIONS[driverKind]?.target;
  return target && target !== LATEST ? target : undefined;
}
