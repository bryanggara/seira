import { posix } from 'node:path';

// Turn "./other.mdx#part" links into absolute page URLs, so a crawler that reads the
// Markdown copy never resolves them against the wrong base. A link is relative to the
// folder of its source file, so `sourcePath` is the file path inside the content folder
// (for example "providers/index.mdx"), not the page URL.
export function absolutizeDocLinks(markdown: string, sourcePath: string, siteUrl: string, docsRoute: string): string {
  const folder = posix.dirname(sourcePath);
  return markdown.replace(
    /\]\(((?:\.\.?\/)[^)\s#]*?)\.mdx?(#[^)\s]*)?\)/g,
    (_match, rel: string, hash: string | undefined) => {
      const target = posix.normalize(posix.join(folder, rel)).replace(/(^|\/)index$/, '').replace(/\/$/, '');
      const path = [docsRoute, target === '.' ? '' : target].filter(Boolean).join('/');
      return `](${siteUrl}${path}${hash ?? ''})`;
    },
  );
}
