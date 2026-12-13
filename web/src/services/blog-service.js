import { token, ApiError } from '@srljs/core';

/** @import { ApiClient } from '@srljs/core' */
/** @import { Post, PostList } from './types.js' */

/** @type {import('@core/foundation/types.js').InjectionToken<BlogService>} */
export const BLOG = token('BlogService');

const PAGE_SIZE = 12;

export class BlogService {
  #client;

  /** @type {Map<string, Post>} */
  #posts = new Map();

  /** @param {ApiClient} client */
  constructor(client) {
    this.#client = client;
  }

  get pageSize() {
    return PAGE_SIZE;
  }

  /**
   * One page of the list, filtered by `tag` when it is given. Nothing is kept,
   * because the list is read again on every visit and the page holds what it
   * shows.
   *
   * @param {{ tag?: string | undefined, offset?: number }} query
   * @param {AbortSignal} [signal]
   * @returns {Promise<PostList>}
   */
  list(query, signal) {
    const { tag, offset = 0 } = query;
    return this.#client.get('/posts', { tag, offset, limit: PAGE_SIZE }, signal);
  }

  /**
   * The post at `slug`, or null when nothing answers for it. A typed URL that
   * names no post is a page that says so, and every other failure rejects.
   *
   * @param {string} slug
   * @param {AbortSignal} [signal] Aborts the request. A cached post ignores it,
   *   because there is no request to abort.
   * @returns {Promise<Post | null>}
   */
  async post(slug, signal) {
    const cached = this.#posts.get(slug);
    if (cached !== undefined) return cached;
    try {
      /** @type {Post} */
      const post = await this.#client.get(`/posts/${encodeURIComponent(slug)}`, undefined, signal);
      this.#posts.set(slug, post);
      return post;
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 404) return null;
      throw cause;
    }
  }

  /** @param {Partial<Post>} post */
  async create(post) {
    /** @type {Post} */
    const created = await this.#client.post('/posts', post);
    this.#posts.set(created.slug, created);
    return created;
  }

  /**
   * @param {number} id
   * @param {Partial<Post>} patch
   */
  async save(id, patch) {
    /** @type {Post} */
    const saved = await this.#client.put(`/posts/${String(id)}`, patch);
    // An edit may have moved the slug, and the entry under the old one would
    // otherwise serve a post that no longer lives at that address.
    for (const [slug, cached] of this.#posts) if (cached.id === id) this.#posts.delete(slug);
    this.#posts.set(saved.slug, saved);
    return saved;
  }

  /**
   * @param {number} id
   * @param {string} slug
   */
  async remove(id, slug) {
    await this.#client.delete(`/posts/${String(id)}`);
    this.#posts.delete(slug);
  }
}
