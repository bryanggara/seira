import { realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export type ClaudeOwnConfigFlag = "--strict-mcp-config" | "--setting-sources";

export interface ClaudeOwnConfigPlan {
  isolated: boolean;
  args: string[];
  /** A guest-confined turn that cannot keep this computer's own Claude setup out: refuse it. */
  refused: boolean;
}

/** Security invariant: a guest-confined turn never loads this computer's own Claude Code setup (user settings, MCP servers,
 * hooks, skills, personal CLAUDE.md), whatever the inherit switch says. If the CLI cannot close it, the turn is refused. */
export function claudeOwnConfigPlan(
  turn: { guest: boolean; inherits: boolean; mcpFromUserConfig?: boolean; userSkillsDir?: string },
  supports: (flag: ClaudeOwnConfigFlag) => boolean,
): ClaudeOwnConfigPlan {
  const isolated = turn.guest || !turn.inherits;
  if (!isolated) return { isolated, args: [], refused: false };
  const strict = (turn.guest || turn.mcpFromUserConfig !== true) && supports("--strict-mcp-config");
  const projectOnly = supports("--setting-sources");
  const args = [
    ...(strict ? ["--strict-mcp-config"] : []),
    ...(projectOnly ? ["--setting-sources", "project"] : []),
    ...(turn.userSkillsDir && !turn.guest ? ["--add-dir", turn.userSkillsDir] : []),
  ];
  return { isolated, args, refused: turn.guest && !(strict && projectOnly) };
}

function realFolder(folder: string): string {
  try {
    return realpathSync(folder);
  } catch {
    return folder;
  }
}

/** The CLAUDE.md files a turn skips. Claude Code loads CLAUDE.md, CLAUDE.local.md and .claude/CLAUDE.md from each folder
 * above its working folder, also with project-only settings, so a guest's turn skips each one above `guestFolder`. */
export function claudeMdExcludes(home: string, guestFolder?: string): string[] {
  const excluded = [join(home, ".claude", "CLAUDE.md")];
  if (guestFolder === undefined) return excluded;
  for (const start of new Set([resolve(guestFolder), realFolder(guestFolder)])) {
    for (let dir = dirname(start); ; dir = dirname(dir)) {
      excluded.push(join(dir, "CLAUDE.md"), join(dir, "CLAUDE.local.md"), join(dir, ".claude", "CLAUDE.md"), join(dir, ".claude", "rules", "**"));
      if (dirname(dir) === dir) break;
    }
  }
  return [...new Set(excluded)];
}
