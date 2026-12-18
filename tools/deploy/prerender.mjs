#!/usr/bin/env node

/**
 * The production build, with a prerendered document for every sitemap route.
 *
 *   npm run build:prerender -- https://santella.dev
 *
 * It reads the sitemap the given origin serves and runs `srl build --app web`
 * with one `--prerender` per route. The pages read /api, /auth and /media on
 * their own origin, so the build forwards those prefixes to the same origin. The
 * forwarding passes GET and HEAD only, so a prerender counts no visit and writes
 * nothing.
 *
 * CI builds before it pushes the new API, so a document holds what the live API
 * answered at build time. The browser runs every resolver again on entry, so a
 * visitor ends on current data either way.
 *
 * Chrome comes from CHROME_PATH, or the first installation chrome-launcher finds.
 */

import { spawnSync } from 'node:child_process';

const FORWARDED = ['/api/', '/auth/', '/media/'];

const argument = process.argv[2];
if (argument === undefined) {
  console.error('usage: npm run build:prerender -- <origin>');
  process.exit(2);
}
const origin = new URL(argument).origin;

const routes = await sitemapRoutes(origin);
console.log(`prerender: ${routes.length} routes from ${origin}/sitemap.xml`);

const result = spawnSync(
  'srl',
  [
    'build',
    '--app',
    'web',
    ...routes.flatMap((route) => ['--prerender', route]),
    ...FORWARDED.flatMap((prefix) => ['--proxy', `${prefix}=${origin}`]),
  ],
  { stdio: 'inherit' },
);
if (result.error !== undefined) throw result.error;
process.exit(result.status ?? 1);

/**
 * The path of every sitemap entry on `origin`.
 *
 * `/` redirects to /projects, so it has no document of its own and is skipped.
 *
 * @param {string} origin
 * @returns {Promise<string[]>}
 */
async function sitemapRoutes(origin) {
  const response = await fetch(`${origin}/sitemap.xml`);
  if (!response.ok) throw new Error(`${origin}/sitemap.xml answered ${response.status}`);
  const xml = await response.text();

  const routes = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)]
    .flatMap(([, loc]) => (loc === undefined ? [] : [new URL(unescapeXml(loc))]))
    .filter((url) => url.origin === origin && url.pathname !== '/')
    .map((url) => url.pathname);

  if (routes.length === 0) throw new Error(`${origin}/sitemap.xml lists no route`);
  return [...new Set(routes)];
}

/** @param {string} text */
function unescapeXml(text) {
  return text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}
