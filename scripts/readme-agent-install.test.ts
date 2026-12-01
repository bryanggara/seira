import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readmePath = "README.md";
const docsPath = "apps/docs/content/docs/getting-started/installation.mdx";
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const exists = (path: string) => existsSync(new URL(`../${path}`, import.meta.url));

function agentInstallSection(path: string): string {
  const lines = read(path).split("\n");
  const start = lines.findIndex((line) => /^#{2,3} Install with your AI agent$/.test(line));
  if (start < 0) throw new Error(`${path} has no "Install with your AI agent" heading`);
  const end = lines.findIndex((line, index) => index > start && /^#{1,3} /.test(line));
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n").trim();
}

const readme = agentInstallSection(readmePath);
const prompts = [...readme.matchAll(/^```text\n([\s\S]*?)^```$/gm)].map((match) => match[1]!);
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
const placeholderHost = "MY_DOMAIN";

describe("Install with your AI agent", () => {
  it("has a desktop prompt and a server prompt in the README", () => {
    expect(prompts).toHaveLength(2);
  });

  it("has the same text in the README and the docs Installation page", () => {
    expect(agentInstallSection(docsPath), `Copy the "Install with your AI agent" section of ${readmePath} into ${docsPath}`).toBe(readme);
  });

  it("links only to files that exist in this repository", () => {
    expect(urls.length).toBeGreaterThan(3);
    for (const url of urls) {
      if (url.startsWith(releaseDownloads) || new URL(url).hostname === placeholderHost.toLowerCase()) continue;
      const file = repoFileOf(url);
      expect(file, `${url} is not a docs page or a file on main`).toBeDefined();
      expect(exists(file!), `${url} points at ${file}, which does not exist`).toBe(true);
    }
  });

  it("names only release files that the README links or the release lists", () => {
    const readmeText = read(readmePath);
    const releaseAssets = read("docs/releasing.md");
    expect(releaseFiles.length).toBeGreaterThan(5);
    for (const name of releaseFiles) {
      const known = readmeText.includes(`${releaseDownloads}${name})`) || releaseAssets.includes(`| \`${name}\` |`);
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
