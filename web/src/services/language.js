import { currentPath, loadPreference, navigate, savePreference, settled, signal, token } from '@srljs/core';

import { keepPlace } from '../reading-place.js';

/** @import { Post, PostSummary, PostVersion } from './types.js' */

/** @type {import('@core/foundation/types.js').InjectionToken<Language>} */
export const LANGUAGE = token('Language');

/** What a post can be written in. */
export const LANGUAGES = ['it', 'en'];

/** What a reader gets when the browser asks for no language the post is in. */
const DEFAULT = 'en';

/**
 * What names itself in the user agent and is nobody reading. `srl server render` is the
 * prerenderer on the server, and the one in CI is a headless Chrome.
 */
const MACHINES = /bot|crawl|spider|slurp|headless|preview|server render/iu;

/**
 * Which language a reader gets a post in, and the swap from one to another.
 *
 * The language is the one the reader last picked, or else the browser's, or else
 * English. Each language of a post has a URL of its own, and the post route's guard
 * sends a reader from one to the other.
 */
export class Language {
  /**
   * The languages of the post on screen, for the switch in the bar. Empty when there is
   * nothing to switch.
   *
   * @type {import('@preact/signals-core').Signal<readonly PostVersion[]>}
   */
  versions = signal([]);

  /** The slug of the version on screen. */
  shown = signal('');

  #browser;

  /** @param {{ languages: readonly string[], userAgent: string, webdriver?: boolean }} [browser] */
  constructor(browser = navigator) {
    this.#browser = browser;
  }

  /**
   * False for a crawler and for the prerender. Both have to find at each URL the
   * language that URL is in.
   */
  get hasReader() {
    return this.#browser.webdriver !== true && !MACHINES.test(this.#browser.userAgent);
  }

  /**
   * The version of `post` to open for this reader. A draft is only for a post with
   * nothing published.
   *
   * @param {PostSummary} post
   * @returns {PostVersion}
   */
  versionFor(post) {
    const all = versionsOf(post);
    const published = all.filter((version) => !version.draft);
    const open = published.length === 0 ? all : published;

    const wanted = [loadPreference('site', 'language'), ...this.#browser.languages, DEFAULT];
    for (const language of wanted) {
      const found = open.find((version) => primary(version.language) === primary(language));
      if (found !== undefined) return found;
    }
    return open[0] ?? post;
  }

  /**
   * Remember a language the reader picked. It wins over the browser's from then on.
   *
   * @param {string} language
   */
  choose(language) {
    savePreference('site', 'language', language);
  }

  /**
   * Note a press on a link to another version, so that the route's guard lets it through
   * in a new tab too.
   *
   * @param {MouseEvent} event a `click`, or an `auxclick` for the middle button
   * @param {PostVersion} version
   * @returns {boolean} whether the press opens the link in this tab
   */
  pick(event, version) {
    if (event.button > 1) return false;
    this.choose(version.language);
    return event.button === 0 && !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);
  }

  /**
   * Swap the post on screen for `version`, and keep the reader at the passage they had
   * reached. The URL is replaced, so Back leaves the post rather than its other language.
   *
   * @param {MouseEvent} event
   * @param {PostVersion} version
   */
  async swap(event, version) {
    if (!this.pick(event, version)) return;
    event.preventDefault();
    if (version.slug === this.shown.value) return;

    const path = postPath(version.slug);
    const body = document.querySelector('md-body');
    const bar = document.querySelector('.top')?.getBoundingClientRect().bottom ?? 0;
    const restore = body === null ? undefined : keepPlace(body, bar);

    await navigate(path, { replace: true });
    const page = body?.closest('post-page');
    if (page === null || page === undefined || currentPath.value !== path) return;
    await settled(page);
    restore?.();
  }

  /**
   * Offer the languages of `post` in the bar, or nothing.
   *
   * @param {Post | null} post
   */
  show(post) {
    const versions = post === null ? [] : versionsOf(post);
    this.versions.value = versions.length > 1 ? versions : [];
    this.shown.value = post?.slug ?? '';
  }
}

/**
 * Every language of a post, the original first. An API older than this page names none,
 * and CI prerenders a deploy against the API of the one before.
 *
 * @param {PostSummary} post
 * @returns {readonly PostVersion[]}
 */
export function versionsOf(post) {
  return post.versions ?? [post];
}

/** @param {string} slug */
export function postPath(slug) {
  return `/blog/${slug}`;
}

/** `it` for `it-IT`. @param {unknown} tag */
function primary(tag) {
  return typeof tag === 'string' ? tag.split('-')[0]?.toLowerCase() : undefined;
}
