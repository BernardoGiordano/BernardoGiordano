import {
  SignalElement,
  defineComponent,
  inject,
  routeParams,
  signal,
  t,
} from '@srljs/core';

import { BLOG } from '../services/blog-service.js';
import { EDIT_MODE } from '../services/edit-mode.js';
import { tagPath } from '../routes.js';

/** @import { PostList, PostSummary } from '../services/types.js' */

/** Thirty tags is five rows of chips, which is why they are at the foot of the
 * page and why only twelve of them show until asked. */
const VISIBLE_TAGS = 12;

/** @type {PostList} */
const EMPTY = { rows: [], total: 0, tags: [] };

export class BlogPage extends SignalElement {
  allTagsShown = signal(false);

  /** True while a "more" read is in flight. */
  isLoadingMore = signal(false);

  /** True when the last "more" read failed. The list above it stays. */
  moreFailed = signal(false);

  /** @type {import('@preact/signals-core').Signal<PostList>} */
  #list = signal(EMPTY);

  /** @type {import('@preact/signals-core').Signal<readonly PostSummary[]>} */
  #more = signal([]);

  /** Aborts the "more" read in flight. */
  #moreRead = new AbortController();

  /**
   * The first page of the list, as the route resolves it before the page mounts.
   * /blog/tag/a to /blog/tag/b re-renders this page in place, so a new list drops
   * the pages "more" added to the old one.
   */
  get list() {
    return this.#list.value;
  }

  set list(value) {
    this.#moreRead.abort();
    this.#list.value = value;
    this.#more.value = [];
    this.allTagsShown.value = false;
    this.moreFailed.value = false;
  }

  /** The tag the list is filtered by, or '' for the whole list. */
  get tag() {
    return routeParams.value.tag ?? '';
  }

  get rows() {
    return [...this.list.rows, ...this.#more.value];
  }

  get canEdit() {
    return inject(EDIT_MODE).isOn;
  }

  get tags() {
    const all = this.list.tags;
    return this.allTagsShown.value ? all : all.slice(0, VISIBLE_TAGS);
  }

  /**
   * Zero once they are all shown, which is what keeps the `+18` chip from
   * standing next to the eighteen tags it was offering to reveal.
   */
  get hiddenTagCount() {
    if (this.allTagsShown.value) return 0;
    return Math.max(0, this.list.tags.length - VISIBLE_TAGS);
  }

  get canCollapseTags() {
    return this.allTagsShown.value && this.list.tags.length > VISIBLE_TAGS;
  }

  toggleTags() {
    this.allTagsShown.value = !this.allTagsShown.value;
  }

  get total() {
    return this.list.total;
  }

  get hasMore() {
    return this.rows.length < this.total;
  }

  /**
   * What an entry says about itself under its summary: how long it takes to
   * read, and how many people have opened it. Joined here rather than as two
   * spans in the template because the middot between them belongs to neither —
   * a post nobody has opened yet would otherwise render a separator with
   * nothing after it, exactly as the tab bar's totals used to.
   *
   * @param {PostSummary} post
   */
  meta(post) {
    const parts = [];
    if (post.readingMinutes) parts.push(t('blog.readingTime', { count: post.readingMinutes }));
    if (post.views) parts.push(t('blog.views', { count: post.views }));
    return parts.join(' · ');
  }

  /** @param {string} name */
  tagHref(name) {
    return tagPath(name);
  }

  /** @param {string} name */
  tagClasses(name) {
    return this.tag === name ? 'chip chip-on' : 'chip';
  }

  /** Read the next page under the list on screen. */
  loadMore() {
    this.#moreRead.abort();
    const read = new AbortController();
    this.#moreRead = read;
    this.isLoadingMore.value = true;
    this.moreFailed.value = false;

    const query = { tag: this.tag === '' ? undefined : this.tag, offset: this.rows.length };
    void inject(BLOG)
      .list(query, read.signal)
      .then((page) => {
        if (!read.signal.aborted) this.#more.value = [...this.#more.value, ...page.rows];
      })
      .catch(() => {
        if (!read.signal.aborted) this.moreFailed.value = true;
      })
      .finally(() => {
        if (this.#moreRead === read) this.isLoadingMore.value = false;
      });
  }

  onDestroy() {
    this.#moreRead.abort();
  }

  /** The count the list is a page of, so "12 of 46" is sayable. */
  get shown() {
    return this.rows.length;
  }
}

await defineComponent({ tag: 'blog-page', element: BlogPage, module: import.meta.url });
