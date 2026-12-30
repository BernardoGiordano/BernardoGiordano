import { token, ApiError } from '@srljs/core';

/** @import { ApiClient } from '@srljs/core' */
/** @import { Post, PostList, PostTranslation } from './types.js' */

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
    this.#replace(saved);
    return saved;
  }

  /** @param {number} id */
  async remove(id) {
    await this.#client.delete(`/posts/${String(id)}`);
    this.#forget(id);
  }

  /**
   * @param {number} id
   * @param {string} language one the post is not in yet
   * @param {PostTranslation} translation
   */
  async createTranslation(id, language, translation) {
    /** @type {Post} */
    const created = await this.#client.post(`/posts/${String(id)}/translations/${language}`, translation);
    this.#replace(created);
    return created;
  }

  /**
   * @param {number} id
   * @param {string} language
   * @param {PostTranslation} translation
   */
  async saveTranslation(id, language, translation) {
    /** @type {Post} */
    const saved = await this.#client.put(`/posts/${String(id)}/translations/${language}`, translation);
    this.#replace(saved);
    return saved;
  }

  /**
   * @param {number} id
   * @param {string} language
   */
  async removeTranslation(id, language) {
    await this.#client.delete(`/posts/${String(id)}/translations/${language}`);
    this.#forget(id);
  }

  /** @param {Post} saved */
  #replace(saved) {
    this.#forget(saved.id);
    this.#posts.set(saved.slug, saved);
  }

  /**
   * Drop a post in every language. A write may have moved a slug, and each version
   * carries the cover, the date and the list of the others.
   *
   * @param {number} id
   */
  #forget(id) {
    for (const [slug, cached] of this.#posts) if (cached.id === id) this.#posts.delete(slug);
  }
}
