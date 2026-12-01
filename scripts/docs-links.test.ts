import { describe, expect, it } from "vitest";
import { absolutizeDocLinks } from "../apps/docs/lib/doc-links.ts";

const site = "https://docs.seira.bot";
const fix = (text: string, sourcePath: string) => absolutizeDocLinks(text, sourcePath, site, "/docs");

describe("absolutizeDocLinks", () => {
  it("resolves a link on a leaf page against its folder", () => {
    expect(fix("[a](./custom-acp.mdx#x)", "providers/model-providers.mdx")).toBe(`[a](${site}/docs/providers/custom-acp#x)`);
    expect(fix("[a](../features/automation.mdx)", "providers/model-providers.mdx")).toBe(`[a](${site}/docs/features/automation)`);
  });

  it("resolves a link on an index page against its own folder", () => {
    expect(fix("[a](./custom-acp.mdx)", "providers/index.mdx")).toBe(`[a](${site}/docs/providers/custom-acp)`);
    expect(fix("[a](./providers/index.mdx)", "index.mdx")).toBe(`[a](${site}/docs/providers)`);
  });

  it("leaves other links alone", () => {
    const text = "[a](https://github.com/seira-bot/seira) [b](/docs/changelog) [c](#top)";
    expect(fix(text, "index.mdx")).toBe(text);
  });
});
