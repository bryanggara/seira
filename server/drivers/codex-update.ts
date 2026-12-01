// What the engine card offers when a newer stable Codex CLI is out: the update command for the configured executable.
import { existsSync } from "node:fs";
import { resolve, sep } from "node:path";
import { cloudHomeConfigured } from "../cloud-home.ts";
import { DATA_DIR } from "../config.ts";
import type { ProviderSnapshot } from "../contracts.ts";
import { npmEnginesPrefix } from "../engine-roots.ts";
import { augmentedPath, findCliCandidates, splitCliString } from "../env-path.ts";
import { pinnedNpmVersion } from "../engine-versions.ts";
import { codexVersionBehind, readLatestCodexRelease } from "./codex-release.ts";

function quoteFor(platform: NodeJS.Platform): (token: string) => string {
  return platform === "win32"
    ? (token) => `'${token.replaceAll("'", "''")}'`
    : (token) => `'${token.replaceAll("'", `'\\''`)}'`;
}

/** Ask the configured executable to update itself, so a non-PATH Codex is the one updated. */
export function codexUpdateCommand(cli: string, platform: NodeJS.Platform = process.platform): string {
  if (cli === "codex") return "codex update";
  const trimmed = cli.trim();
  const tokens = trimmed.includes(" ") && existsSync(trimmed)
    ? [trimmed]
    : splitCliString(trimmed);
  const command = (tokens.length > 0 ? tokens : [trimmed]).map(quoteFor(platform)).join(" ");
  return platform === "win32" ? `& ${command} update` : `${command} update`;
}

/** The app's npm folder when the configured CLI runs the copy the app installed there, else null. */
export function appCodexPrefix(cli: string, baseDir: string = DATA_DIR, path: string = augmentedPath()): string | null {
  const words = splitCliString(cli.trim());
  if (words.length !== 1) return null;
  const found = findCliCandidates(words[0]!, path)[0];
  const prefix = resolve(npmEnginesPrefix(baseDir));
  return found && resolve(found).startsWith(`${prefix}${sep}`) ? prefix : null;
}

/** Codex's `update` reinstalls into npm's default folder, and a terminal's `codex` finds the person's own copy, so the
 * app's copy is updated in the app's folder. Codex ships its native binary as an optional dependency. */
export function appCodexUpdateCommand(prefix: string, platform: NodeJS.Platform = process.platform): string {
  return `npm install -g --prefix ${quoteFor(platform)(prefix)} --include=optional @openai/codex@latest`;
}

export async function codexReleaseUpdate(
  version: string,
  cli: string,
  onCloud = cloudHomeConfigured(),
  appPrefix: string | null = appCodexPrefix(cli),
): Promise<ProviderSnapshot["update"] | undefined> {
  const latest = await readLatestCodexRelease();
  if (!latest || !codexVersionBehind(version, latest)) return undefined;
  // My Cloud's Codex comes with the image, in a folder nobody can write to, and updates with the Cloud: nothing to offer there.
  if (onCloud) return undefined;
  const pinned = pinnedNpmVersion("codex");
  const needsTerminal = pinned !== undefined && codexVersionBehind(pinned, latest);
  return {
    title: `Update Codex to ${latest}`,
    message: needsTerminal
      ? `A newer stable Codex CLI is available (installed: ${version}). The app installer supplies tested version ${pinned}. To install ${latest}, use the terminal command below, then refresh models. Model availability also depends on your signed-in account.`
      : `A newer stable Codex CLI is available (installed: ${version}). Update it, then refresh models. Model availability also depends on your signed-in account.`,
    command: appPrefix ? appCodexUpdateCommand(appPrefix) : codexUpdateCommand(cli),
    ...(needsTerminal ? { serverInstall: false as const } : {}),
  };
}
