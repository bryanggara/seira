#!/usr/bin/env node
// Copies the "Install with your AI agent" prompts from README.md into the docs Installation page:
//
//   node scripts/sync-readme-agent-install.mjs            rewrites the block in the docs page
//   node scripts/sync-readme-agent-install.mjs --check    fails when the docs page is not what it would write
//
// README.md is the source: the lines between its agent-install:start and agent-install:end comments replace the lines
// between the same markers, written as MDX comments, in the docs page. scripts/readme-agent-install.test.ts runs the
// check in CI.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const README = "README.md";
export const DOCS_PAGE = "apps/docs/content/docs/getting-started/installation.mdx";

const README_MARKERS = { start: /^<!-- agent-install:start\b.*-->$/, end: /^<!-- agent-install:end -->$/ };
const MDX_MARKERS = { start: /^\{\/\* agent-install:start\b.*\*\/\}$/, end: /^\{\/\* agent-install:end \*\/\}$/ };

/** The lines of `text` and where its one start marker and its one end marker are. */
function marked(text, markers, name) {
  const lines = text.split(/\r?\n/);
  const starts = lines.flatMap((line, index) => (markers.start.test(line) ? [index] : []));
  const ends = lines.flatMap((line, index) => (markers.end.test(line) ? [index] : []));
  if (starts.length !== 1 || ends.length !== 1 || ends[0] < starts[0]) {
    throw new Error(`${name} needs one agent-install:start marker and one agent-install:end marker after it`);
  }
  return { lines, start: starts[0], end: ends[0] };
}

/** The README's lines between its markers. */
export function agentInstallBlock(readme) {
  const { lines, start, end } = marked(readme, README_MARKERS, README);
  return lines.slice(start + 1, end);
}

/** The docs page with the README's block between its markers, the rest of the page unchanged, with LF line endings. */
export function syncedDocsPage(readme, page) {
  const block = agentInstallBlock(readme);
  let fenced = false;
  for (const line of block) {
    if (line.startsWith("```")) fenced = !fenced;
    else if (!fenced && /[<{]/.test(line)) throw new Error(`MDX reads < and { outside a code block as markup: ${line}`);
  }
  const { lines, start, end } = marked(page, MDX_MARKERS, DOCS_PAGE);
  return [...lines.slice(0, start + 1), ...block, ...lines.slice(end)].join("\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const read = (path) => readFileSync(join(ROOT, path), "utf8");
  try {
    const page = read(DOCS_PAGE);
    const synced = syncedDocsPage(read(README), page);
    const same = synced === page.replace(/\r\n/g, "\n");
    if (process.argv.includes("--check")) {
      if (!same) {
        console.error(`${DOCS_PAGE} does not match ${README}. Run: node scripts/sync-readme-agent-install.mjs`);
        process.exit(1);
      }
    } else if (!same) {
      writeFileSync(join(ROOT, DOCS_PAGE), synced);
      console.log(`copied the agent install prompts from ${README} to ${DOCS_PAGE}`);
    } else {
      console.log(`${DOCS_PAGE} already matches ${README}`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
