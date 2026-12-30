import { token, signal } from '@srljs/core';

/** @import { ApiClient } from '@srljs/core' */
/** @import { ReadonlySignal } from '@preact/signals-core' */
/** @import { Profile, SiteLink, SiteTotals } from './types.js' */

/** @type {import('@core/foundation/types.js').InjectionToken<ContentService>} */
export const CONTENT = token('ContentService');

/**
 * What /site answers. `newsletter` says whether there is a list to sign up to.
 *
 * @typedef {{
 *   profile: Profile | null,
 *   links: readonly SiteLink[],
 *   totals: SiteTotals | null,
 *   newsletter?: boolean,
 * }} Site
 */

/**
 * The shell's signals, as the shell's route resolves them.
 *
 * @typedef {{
 *   profile: ReadonlySignal<Profile | null>,
 *   links: ReadonlySignal<readonly SiteLink[]>,
 *   totals: ReadonlySignal<SiteTotals | null>,
 *   newsletter: ReadonlySignal<boolean>,
 * }} SiteSignals
 */

/**
 * The shell's data in one request: the profile and the links are on every page, and the
 * totals travel with them so that no page adds up a list to print a number.
 */
export class ContentService {
  #client;

  /** @type {import('@preact/signals-core').Signal<Profile | null>} */
  profile = signal(null);

  /** @type {import('@preact/signals-core').Signal<readonly SiteLink[]>} */
  links = signal([]);

  /** @type {import('@preact/signals-core').Signal<SiteTotals | null>} */
  totals = signal(null);

  newsletter = signal(false);

  /** @type {SiteSignals} */
  site = { profile: this.profile, links: this.links, totals: this.totals, newsletter: this.newsletter };

  /** @param {ApiClient} client */
  constructor(client) {
    this.#client = client;
  }

  /**
   * Read /site into the signals. Every call asks again, because /site
   * answers differently for a session that can edit and the shell is entered
   * again after a sign-in.
   *
   * Rejects when the read fails, so the navigation that asked fails with it and
   * the signals keep what they had. A read whose navigation was superseded writes
   * nothing.
   *
   * @param {AbortSignal} [signal]
   * @returns {Promise<SiteSignals>}
   */
  async load(signal) {
    /** @type {Site} */
    const body = await this.#client.get('/site', undefined, signal);
    signal?.throwIfAborted();
    this.profile.value = body.profile;
    this.links.value = body.links;
    this.totals.value = body.totals;
    this.newsletter.value = body.newsletter ?? false;
    return this.site;
  }

  /** @param {Partial<Profile>} patch */
  async saveProfile(patch) {
    /** @type {Profile} */
    const saved = await this.#client.put('/profile', patch);
    this.profile.value = saved;
    return saved;
  }

  /** @param {Omit<SiteLink, 'id' | 'position'>} link */
  async addLink(link) {
    /** @type {SiteLink} */
    const created = await this.#client.post('/links', link);
    this.links.value = [...this.links.value, created];
    return created;
  }

  /**
   * @param {number} id
   * @param {Partial<SiteLink>} patch
   */
  async saveLink(id, patch) {
    /** @type {SiteLink} */
    const saved = await this.#client.put(`/links/${String(id)}`, patch);
    this.links.value = this.links.value.map((link) => (link.id === id ? saved : link));
    return saved;
  }

  /** @param {number} id */
  async removeLink(id) {
    await this.#client.delete(`/links/${String(id)}`);
    this.links.value = this.links.value.filter((link) => link.id !== id);
  }

  /** @param {readonly number[]} ids */
  async reorderLinks(ids) {
    /** @type {readonly SiteLink[]} */
    const rows = await this.#client.post('/links/reorder', { ids });
    this.links.value = rows;
  }
}
