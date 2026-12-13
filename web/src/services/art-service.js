import { token, signal } from '@srljs/core';

/** @import { ApiClient } from '@srljs/core' */
/** @import { ArtWork } from './types.js' */

/** @type {import('@core/foundation/types.js').InjectionToken<ArtService>} */
export const ART = token('ArtService');

export class ArtService {
  #client;

  /**
   * The tab's rows. Create, save and remove write to it with no read behind them,
   * so the page renders this signal, and the route resolves to it.
   *
   * @type {import('@preact/signals-core').Signal<readonly ArtWork[]>}
   */
  rows = signal([]);

  #loaded = false;

  /** @param {ApiClient} client */
  constructor(client) {
    this.#client = client;
  }

  /**
   * The rows, read on the first call and kept. A tab visited again shows what it
   * showed, and the writes below keep it current.
   *
   * Rejects when the read fails, so the navigation that asked fails with it. A
   * read whose navigation was superseded writes nothing, and the next call asks
   * again.
   *
   * @param {AbortSignal} [signal]
   */
  async load(signal) {
    if (!this.#loaded) {
      /** @type {{ rows: readonly ArtWork[] }} */
      const body = await this.#client.get('/art', undefined, signal);
      signal?.throwIfAborted();
      this.rows.value = body.rows;
      this.#loaded = true;
    }
    return this.rows;
  }

  /** @param {Partial<ArtWork>} work */
  async create(work) {
    /** @type {ArtWork} */
    const created = await this.#client.post('/art', work);
    this.rows.value = sortByRelease([...this.rows.value, created]);
    return created;
  }

  /**
   * @param {number} id
   * @param {Partial<ArtWork>} patch
   */
  async save(id, patch) {
    /** @type {ArtWork} */
    const saved = await this.#client.put(`/art/${String(id)}`, patch);
    this.rows.value = sortByRelease(this.rows.value.map((row) => (row.id === id ? saved : row)));
    return saved;
  }

  /** @param {number} id */
  async remove(id) {
    await this.#client.delete(`/art/${String(id)}`);
    this.rows.value = this.rows.value.filter((row) => row.id !== id);
  }
}

/**
 * Release date descending, which is the only order this tab has. The server sorts
 * too; this keeps an edit from jumping the row out of order until the next load.
 *
 * @param {readonly ArtWork[]} rows
 * @returns {readonly ArtWork[]}
 */
function sortByRelease(rows) {
  return [...rows].sort((left, right) => right.releasedOn.localeCompare(left.releasedOn));
}
