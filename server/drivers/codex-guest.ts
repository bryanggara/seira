import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { keepsOwnSetupOut } from "../contracts.ts";
import { codexSkillRoots } from "../imported-skills.ts";
import { deniedNativeSkills } from "../native-skill-choices.ts";
import { userHome } from "../env-path.ts";

const plainRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;

/** A guest-driven turn's app-server: shell, unified exec and image reads (codex-cli 0.159.0
 * `features`) off, web search too. Security invariant: this computer's own hooks, notify command, memories and ChatGPT
 * apps (codex-cli 0.172.0 `features`) stay out of it too. */
export const GUEST_CONFINED_CODEX_ARGS = [
  "-c", "features.shell_tool=false", "-c", "features.unified_exec=false", "-c", "features.view_image=false", "-c", 'web_search="disabled"',
  "-c", "features.hooks=false", "-c", "features.memories=false", "-c", "features.apps=false", "-c", "notify=[]",
] as const;

export function codexShellDisabled(config: unknown): boolean {
  const features = plainRecord(plainRecord(config)?.features);
  return features?.shell_tool === false && features?.unified_exec === false && features?.view_image === false;
}

/** Security invariant: a guest's turn runs only when Codex took every closer and has no MCP server on but the ones this
 * turn mounted, so nothing from this computer's own Codex setup reaches the guest. */
export function codexGuestConfigClosed(config: unknown, mounted: ReadonlySet<string>): boolean {
  const record = plainRecord(config);
  const features = plainRecord(record?.features);
  if (!codexShellDisabled(config) || features?.hooks !== false || features?.memories !== false || features?.apps !== false) return false;
  const notify = record?.notify;
  if (notify !== undefined && !(Array.isArray(notify) && notify.length === 0)) return false;
  const servers = record?.mcp_servers;
  if (servers === undefined) return true;
  const catalog = plainRecord(servers);
  if (!catalog) return false;
  return Object.entries(catalog).every(([name, entry]) => mounted.has(name) || plainRecord(entry)?.enabled === false);
}

const homeOf = (env: Record<string, string | undefined>) => env.CODEX_HOME || join(userHome(env), ".codex");

/** Security invariant: Codex reads its home folder's AGENTS.md into every turn and has no switch to leave it out, so a
 * guest's turn never runs on a Codex home that has one. */
export function codexHomeHasInstructions(env: Record<string, string | undefined>): boolean {
  return ["AGENTS.override.md", "AGENTS.md"].some((name) => {
    try {
      return readFileSync(join(homeOf(env), name), "utf8").trim().length > 0;
    } catch {
      return false;
    }
  });
}

function skillFilesIn(root: string, depth = 3): string[] {
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const path = join(root, entry.name);
    if (entry.name === "SKILL.md") return [path];
    return depth > 1 && (entry.isDirectory() || entry.isSymbolicLink()) ? skillFilesIn(path, depth - 1) : [];
  });
}

const isFile = (path: string) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** `-c skills.config=[…]` selecting each SKILL.md this bot switched off by absolute path: a `name` selector would also
 * match the same-named skills linked into the turn's `.agents/skills`. codex-cli (0.163.0–0.167.0) keeps
 * `[[skills.config]]` from config.toml in effect alongside it and reads the list once per turn. */
export function codexDisabledNativeSkillArgs(botId: string | undefined, env: Record<string, string | undefined>, alsoOff: readonly string[] = []): string[] {
  const denied: { names: string[]; origins: string[] } = botId ? deniedNativeSkills(botId) : { names: [], origins: [] };
  const inRoots = codexSkillRoots(userHome(env), env.CODEX_HOME).flatMap((root) => denied.names.map((name) => join(root, name, "SKILL.md")));
  const files = [...new Set([...inRoots, ...denied.origins, ...alsoOff])].filter(isFile);
  if (!files.length) return [];
  const tables = files.map((file) => `{path=${JSON.stringify(file)},enabled=false}`).join(",");
  return ["-c", `skills.config=[${tables}]`];
}

/** Guest confinement and per-bot native skill disables for one Codex turn. A turn that keeps this computer's own setup out
 * gets the guest closers and none of this computer's own skills. */
export function codexTurnConfigArgs(turn: { guestConfined?: boolean; asksForEveryTool?: boolean; botId?: string }, env: Record<string, string | undefined>): string[] {
  const closed = keepsOwnSetupOut(turn);
  const ownSkills = closed ? codexSkillRoots(userHome(env), env.CODEX_HOME).flatMap((root) => skillFilesIn(root)) : [];
  return [
    ...(closed ? GUEST_CONFINED_CODEX_ARGS : []),
    ...codexDisabledNativeSkillArgs(turn.botId, env, ownSkills),
  ];
}
