import type { MetadataRoute } from 'next';
import { siteUrl } from '@/lib/shared';

// A static export prerenders a metadata route only when it is marked static.
export const dynamic = 'force-static';

const crawlers = [
  'Googlebot',
  'Bingbot',
  'Applebot-Extended',
  'Google-Extended',
  'GPTBot',
  'OAI-SearchBot',
  'ChatGPT-User',
  'ClaudeBot',
  'Claude-SearchBot',
  'Claude-User',
  'PerplexityBot',
  'Perplexity-User',
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: '*', allow: '/' },
      // The Markdown copies for AI readers are not pages for search results.
      { userAgent: 'Googlebot', allow: '/', disallow: ['/llms-full.txt', '/llms.mdx/'] },
      { userAgent: 'Bingbot', allow: '/', disallow: ['/llms-full.txt', '/llms.mdx/'] },
      ...crawlers
        .filter((userAgent) => userAgent !== 'Googlebot' && userAgent !== 'Bingbot')
        .map((userAgent) => ({ userAgent, allow: '/' })),
    ],
    sitemap: `${siteUrl}/sitemap.xml`,
  };
}
