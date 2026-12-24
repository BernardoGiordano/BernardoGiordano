import { inject } from '@srljs/core';

import { CONTENT } from './services/content-service.js';

/** @import { HeadContext, RouteHead } from '@core/navigation/types.js' */
/** @import { Post } from './services/types.js' */

/*
 * The head of every page: its title, the description a search result quotes and
 * the tags a link preview reads. srl writes it on each navigation, and a
 * prerendered document carries it (ADR-0157 in srl).
 *
 * A link preview is read away from this site, so its URLs are absolute. The
 * prerender serves the page from a local origin, so the origin is named here.
 */

export const SITE_ORIGIN = 'https://santella.dev';

/** What a page is titled after when the profile has no name. */
const SITE_TITLE = 'Bernardo Giordano';

/**
 * What one page says about itself. The profile fills in the rest.
 *
 * @typedef {{ title?: string, description?: string, image?: string }} Page
 */

/**
 * The head of the page at `pathname`. The shell's resolver has filled the profile
 * by the time any head runs, because every level resolves before the heads do.
 *
 * @param {string} pathname
 * @param {Page} [page]
 * @returns {RouteHead}
 */
export function siteHead(pathname, page = {}) {
  const profile = inject(CONTENT).profile.value;
  const site = profile?.name || SITE_TITLE;
  const title = page.title === undefined ? site : `${page.title} — ${site}`;
  const description = page.description ?? (profile?.headline || profile?.bio.slice(0, 200) || '');
  const image = page.image || profile?.avatarShareUrl || '';

  return {
    title,
    meta: [
      { name: 'description', content: description },
      { property: 'og:title', content: title },
      { property: 'og:description', content: description },
      { property: 'og:url', content: `${SITE_ORIGIN}${pathname}` },
      { property: 'og:type', content: 'website' },
      { name: 'twitter:card', content: 'summary_large_image' },
      ...(image === '' ? [] : [{ property: 'og:image', content: absolute(image) }]),
    ],
  };
}

/**
 * The head of a tab, titled with the tab's name. A tagged blog list is titled as
 * the blog, because the tag comes from the URL and anybody can write one.
 *
 * @param {string} name
 * @returns {(context: HeadContext) => RouteHead}
 */
export function sectionHead(name) {
  return ({ pathname }) => siteHead(pathname, { title: name });
}

/**
 * The head of one post, from the post its route resolved.
 *
 * @param {HeadContext} context
 * @returns {RouteHead}
 */
export function postHead({ pathname, data }) {
  const post = /** @type {Post} */ (data.post);
  return siteHead(pathname, {
    title: post.title,
    description: post.summary || firstParagraph(post.body),
    image: post.coverShareUrl,
  });
}

/**
 * The opening paragraph of a Markdown body as plain text, cut at `limit`.
 *
 * @param {string} markdown
 * @param {number} [limit]
 * @returns {string}
 */
export function firstParagraph(markdown, limit = 200) {
  for (const block of markdown.split('\n\n')) {
    const text = block.replace(/[#*_>`[\]!]|\(https?:\/\/[^)]*\)/gu, '').trim();
    if (text !== '') return text.length > limit ? `${text.slice(0, limit).trimEnd()}…` : text;
  }
  return '';
}

/** @param {string} url */
function absolute(url) {
  return url.startsWith('http://') || url.startsWith('https://') ? url : `${SITE_ORIGIN}${url}`;
}
