// Link checker for the static export in out/. Run it after `pnpm docs:build`.
// It fails on a broken internal link, a sitemap entry that redirects or is missing,
// a canonical URL that differs from the page, a private app URL in the sitemap,
// and a relative .md or .mdx link in a Markdown copy.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'out');
const site = 'https://docs.seira.bot';
const errors = [];

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

function isSiteUrl(href) {
  return href === site || href.startsWith(`${site}/`) || href.startsWith(`${site}#`) || href.startsWith(`${site}?`);
}

const files = walk(out);
const redirects = new Set(
  readFileSync(join(out, '_redirects'), 'utf8')
    .split('\n')
    .map((l) => l.trim().split(/\s+/)[0])
    .filter((p) => p?.startsWith('/')),
);

function exists(path) {
  const clean = path.replace(/\/$/, '') || '/';
  if (clean === '/') return existsSync(join(out, 'index.html'));
  return [clean, `${clean}.html`, `${clean}/index.html`].some((c) => {
    const f = join(out, c);
    return existsSync(f) && statSync(f).isFile();
  });
}

const pages = files.filter((f) => f.endsWith('.html'));
for (const file of pages) {
  const html = readFileSync(file, 'utf8');
  const rel = '/' + file.slice(out.length + 1).replace(/(^|\/)index\.html$/, '').replace(/\.html$/, '');
  for (const [, href] of html.matchAll(/<a\s[^>]*?href="([^"]*)"/g)) {
    if (/^(https?:|mailto:|tel:|#|javascript:)/.test(href) && !isSiteUrl(href)) continue;
    const path = href.replace(site, '').split('#')[0].split('?')[0];
    if (!path) continue;
    const target = path.startsWith('/') ? path : posix.join(posix.dirname(rel + '/x'), path);
    if (redirects.has(target) || target === '/') {
      errors.push(`${rel}: link to redirecting URL ${href}`);
    } else if (!exists(target)) {
      errors.push(`${rel}: broken link ${href}`);
    }
  }
  const canonical = html.match(/<link[^>]*rel="canonical"[^>]*href="([^"]*)"/)?.[1];
  if (canonical && rel.startsWith('/docs') && canonical !== `${site}${rel === '/' ? '' : rel}`) {
    errors.push(`${rel}: canonical is ${canonical}`);
  }
}

const sitemap = readFileSync(join(out, 'sitemap.xml'), 'utf8');
for (const [, loc] of sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)) {
  if (!loc.startsWith(`${site}/`)) errors.push(`sitemap: foreign URL ${loc}`);
  const path = loc.slice(site.length);
  if (redirects.has(path) || path === '/') errors.push(`sitemap: redirecting URL ${loc}`);
  else if (!exists(path)) errors.push(`sitemap: missing page ${loc}`);
  if (/cloud\.seira\.bot/.test(loc)) errors.push(`sitemap: app URL ${loc}`);
}

for (const file of files.filter((f) => /llms.*\.txt$|content\.md$/.test(f))) {
  const text = readFileSync(file, 'utf8');
  const bad = text.match(/\]\(\.{1,2}\/[^)]*\.mdx?[^)]*\)/);
  if (bad) errors.push(`${file.slice(out.length)}: relative Markdown link ${bad[0]}`);
  const name = file.slice(out.length);
  for (const [, url] of text.matchAll(/\]\((https:\/\/docs\.seira\.bot[^)\s]*)\)/g)) {
    if (!isSiteUrl(url)) continue;
    const path = url.slice(site.length).split('#')[0].split('?')[0] || '/';
    if (redirects.has(path) || path === '/') errors.push(`${name}: link to redirecting URL ${url}`);
    else if (!exists(path)) errors.push(`${name}: broken link ${url}`);
  }
}

if (errors.length) {
  console.error(`${errors.length} link problem(s):\n${[...new Set(errors)].join('\n')}`);
  process.exit(1);
}
console.log(`Link check passed: ${pages.length} pages, sitemap and Markdown copies are clean.`);
