import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { agentInstallBlock, DOCS_PAGE, README, syncedDocsPage } from "./sync-readme-agent-install.mjs";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const exists = (path: string) => existsSync(new URL(`../${path}`, import.meta.url));

const readme = read(README);
const block = agentInstallBlock(readme).join("\n");
const prompts = [...block.matchAll(/^```text\n([\s\S]*?)^```$/gm)].map((match) => match[1]!);
const urls = prompts.flatMap((prompt) => [...prompt.matchAll(/https:\/\/[^\s"]+/g)].map((match) => match[0]));
const releaseFiles = [...new Set(prompts.flatMap((prompt) => [...prompt.matchAll(/\b(?:Seira[\w.-]*\.(?:exe|dmg|deb|AppImage)|SHA256SUMS-[\w-]+\.txt)\b/g)].map((match) => match[0])))];

function repoFileOf(url: string): string | undefined {
  const { hostname, pathname } = new URL(url);
  if (hostname === "docs.seira.bot" && pathname.startsWith("/docs/")) {
    const page = `apps/docs/content/docs/${pathname.slice("/docs/".length)}`;
    return [`${page}.mdx`, `${page}/index.mdx`].find(exists) ?? `${page}.mdx`;
  }
  if (hostname === "raw.githubusercontent.com" && pathname.startsWith("/seira-bot/seira/main/")) return pathname.slice("/seira-bot/seira/main/".length);
  if (hostname === "github.com" && pathname.startsWith("/seira-bot/seira/blob/main/")) return pathname.slice("/seira-bot/seira/blob/main/".length);
  return undefined;
}

const releaseDownloads = "https://github.com/seira-bot/seira/releases/latest/download/";
// The installed server's own addresses in the server prompt, and the file that names each route.
const serverRoutes: Record<string, string> = {
  "/api/health": "server/index.ts",
  "/.well-known/seira/environment": "packages/phone-protocol/src/wire-names.ts",
};

describe("Install with your AI agent", () => {
  it("has a desktop prompt and a server prompt in the README", () => {
    expect(prompts).toHaveLength(2);
  });

  it("keeps the docs Installation page what scripts/sync-readme-agent-install.mjs writes from the README", () => {
    const page = read(DOCS_PAGE);
    expect(page, `Run: node scripts/sync-readme-agent-install.mjs`).toBe(syncedDocsPage(readme, page));
    expect(readme).toMatch(/^<!-- agent-install:start\b.*run: node scripts\/sync-readme-agent-install\.mjs -->$/m);
  });

  it("rewrites only the marked block of the docs page, and refuses a page or README it cannot sync", () => {
    const page = read(DOCS_PAGE);
    const edited = page.replace("Change nothing else on my system.", "Change anything you like.");
    expect(edited).not.toBe(page);
    expect(syncedDocsPage(readme, edited)).toBe(page);
    expect(syncedDocsPage(readme, page.replace("## Install an agent CLI", "## Install a CLI"))).toBe(page.replace("## Install an agent CLI", "## Install a CLI"));

    expect(() => syncedDocsPage(readme, page.replace("{/* agent-install:end */}", ""))).toThrow(/installation\.mdx needs one agent-install:start/);
    expect(() => syncedDocsPage(readme.replace("<!-- agent-install:end -->", ""), page)).toThrow(/README\.md needs one/);
    expect(() => syncedDocsPage(`${readme}\n<!-- agent-install:end -->\n`, page)).toThrow(/README\.md needs one/);
    expect(() => syncedDocsPage(readme.replace("Copy one of these prompts", "Copy <one> of these prompts"), page)).toThrow(/MDX reads/);
  });

  it("reads a README and a docs page with CRLF line endings, as a Windows checkout with core.autocrlf makes them, and writes LF", () => {
    const page = read(DOCS_PAGE);
    const crlf = (text: string) => text.replace(/\r?\n/g, "\r\n");
    expect(crlf(page)).not.toBe(page);
    expect(syncedDocsPage(crlf(readme), crlf(page))).toBe(page);
  });

  it("links only to files that exist in this repository, and to routes the installed server answers", () => {
    expect(urls.length).toBeGreaterThan(3);
    for (const url of urls) {
      if (url.startsWith(releaseDownloads)) continue;
      const { hostname, pathname } = new URL(url);
      if (hostname === "my_domain") {
        expect(serverRoutes[pathname], `${url} is not a route this test knows`).toBeDefined();
        expect(read(serverRoutes[pathname]!), `${serverRoutes[pathname]} no longer names ${pathname}`).toContain(`"${pathname}"`);
        continue;
      }
      const file = repoFileOf(url);
      expect(file, `${url} is not a docs page or a file on main`).toBeDefined();
      expect(exists(file!), `${url} points at ${file}, which does not exist`).toBe(true);
    }
    expect(urls).toContain("https://MY_DOMAIN/.well-known/seira/environment");
  });

  it("names only release files that the README links or the release lists", () => {
    const releaseAssets = read("docs/releasing.md");
    expect(releaseFiles.length).toBeGreaterThan(5);
    for (const name of releaseFiles) {
      const known = readme.includes(`${releaseDownloads}${name})`) || releaseAssets.includes(`| \`${name}\` |`);
      expect(known, `${name} is not a release download`).toBe(true);
    }
  });

  it("uses only options that deploy/install.sh accepts", () => {
    const installer = read("deploy/install.sh");
    const options = prompts.flatMap((prompt) => [...prompt.matchAll(/install\.sh \| sudo sh -s -- (.*)$/gm)]).flatMap((match) => match[1]!.match(/--[a-z-]+/g) ?? []);
    expect(options).toContain("--check");
    for (const option of options) expect(installer, option).toMatch(new RegExp(`^\\s*(?:[\\w-]+ \\| )*${option}(?: \\| [\\w-]+)*\\)`, "m"));
  });
});
