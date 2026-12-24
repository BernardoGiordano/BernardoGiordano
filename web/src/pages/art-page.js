import {
  SignalElement,
  defineComponent,
  signal,
  inject,
  t,
  bypassSecurityTrustResourceUrl,
} from '@srljs/core';

import { ART } from '../services/art-service.js';
import { EDIT_MODE } from '../services/edit-mode.js';
import { EditOutlet } from '../components/edit-outlet.js';
import { PixelCover } from '../components/pixel-cover.js';
import { printPage } from '../entrance.js';
import { monthAndYear } from '../format.js';
import { failureKey } from '../forms.js';

/** @import { ReadonlySignal } from '@preact/signals-core' */
/** @import { ArtWork } from '../services/types.js' */

const BANDCAMP_ORIGIN = 'https://bandcamp.com';

/**
 * The player's link colour, `--ui-color-accent` of the light theme. The player is
 * always asked for in white, and site.css blends it into the page in either theme.
 */
const PLAYER_LINK = '5d5294';

/**
 * The player's geometry, measured off the rendered player rather than guessed.
 *
 * Bandcamp stretches its track list to fill whatever height the iframe is given
 * and scrolls internally past it, so the player never shrinks to its own
 * content: one fixed height is right for one record and wrong for every other.
 * The old 460px was right for none of them — an eight-track record left a band
 * of Bandcamp's own white under the last row.
 *
 * `chrome` is the title, the credit line, the transport, the list's rules and
 * its scroll gutter; `row` is one track. 132 + 33n lands within a pixel of the
 * row's rule.
 *
 * `rows` is both the cap and the default. A record is a block on a page of
 * blocks, and a long one taking six hundred pixels of it pushes the next record
 * off the screen; five rows is a player rather than a document. Past that the
 * list scrolls, which is Bandcamp's own behaviour and the reason a height under
 * the content is safe: the frame is short on purpose, so the scrollbar reads as
 * a list that continues rather than as a box that was measured wrong. A record
 * whose tracks this site does not hold gets those five rows too — Bandcamp knows
 * the track list either way, and the alternative was the transport on its own,
 * which is what a record with no `tracks` rows used to show.
 */
const PLAYER_SIZE = { chrome: 132, row: 33, rows: 5 };

/** No row has this id, so it is the one that means "the row being added". */
const NEW_ROW = 0;

export class ArtPage extends SignalElement {
  editing = signal(-1);
  busyId = signal(-1);
  errorKey = signal('');

  /**
   * The records, as the route resolves them before the page mounts. The signal
   * is the art service's own, so the editor's writes show here.
   *
   * @type {ReadonlySignal<readonly ArtWork[]>}
   */
  rows = signal([]);

  onMount() {
    printPage(this.lifetime);
  }

  get canEdit() {
    return inject(EDIT_MODE).isOn;
  }

  get errorMessage() {
    return this.errorKey.value === '' ? '' : t(this.errorKey.value);
  }

  /**
   * The embed URL, trusted for a resource sink after the album id is checked to
   * be digits and the origin is fixed here rather than taken from the record.
   *
   * `artwork=none` drops Bandcamp's own cover — the one above it is ours, and a
   * second one a few sizes smaller was never doing anything the first didn't.
   *
   * `tracklist=true` always. It used to be asked for only when this site's own
   * record named its tracks, which is a field almost none of them fills in, so
   * the player on the page was the transport and nothing else — the list is the
   * reason the large player is here at all, and Bandcamp knows the tracks
   * whether or not the row beside it does. `embedHeight` sizes the frame to
   * five rows in that case.
   *
   * The player is on the page rather than behind a button — a record you cannot
   * hear without a click first is a record nobody hears — and `loading="lazy"`
   * in the template is what keeps a page of them from opening every connection
   * at once.
   *
   * @param {ArtWork} work
   */
  embedUrl(work) {
    if (!/^\d+$/u.test(work.bandcampAlbumId)) return '';
    const url = new URL(
      `/EmbeddedPlayer/album=${work.bandcampAlbumId}/size=large/bgcol=ffffff/linkcol=${PLAYER_LINK}/tracklist=true/artwork=none/`,
      BANDCAMP_ORIGIN,
    );
    return bypassSecurityTrustResourceUrl(url.href);
  }

  /**
   * The frame's height in pixels: the track list's own height up to five rows,
   * so a short record ends on its last rule and a long one ends on a fifth row
   * with the rest under Bandcamp's scroll. Never a height between rows — that
   * is the half-row that makes a list look clipped rather than continued.
   *
   * Bound as the iframe's `height` attribute rather than fixed in the
   * stylesheet, which is what let one number stand for every record. Width
   * stays 100%: the frame is still fluid, only its height is told what the
   * content is.
   *
   * @param {ArtWork} work
   */
  embedHeight(work) {
    const known = work.tracks.length;
    const tracks = known === 0 ? PLAYER_SIZE.rows : Math.min(known, PLAYER_SIZE.rows);
    return PLAYER_SIZE.chrome + PLAYER_SIZE.row * tracks;
  }

  /**
   * What the thing is and when it came out, over its title.
   *
   * @param {ArtWork} work
   */
  kindFacts(work) {
    const kind = work.kind.charAt(0).toUpperCase() + work.kind.slice(1);
    return [kind, monthAndYear(work.releasedOn)].filter((fact) => fact !== '');
  }

  /**
   * Who made it, who put it out, and the number on the spine.
   *
   * @param {ArtWork} work
   */
  creditFacts(work) {
    return [work.subtitle, work.label, work.catalogNumber].filter((fact) => fact !== '');
  }

  /** @param {ArtWork} work */
  hasEmbed(work) {
    return /^\d+$/u.test(work.bandcampAlbumId);
  }

  /* ── Editing ────────────────────────────────────────────────────────────── */

  get isCreating() {
    return this.editing.value === NEW_ROW;
  }

  /** @param {ArtWork} work */
  isEditing(work) {
    return this.editing.value === work.id;
  }

  /** @param {ArtWork} work */
  isBusy(work) {
    return this.busyId.value === work.id;
  }

  openNew() {
    this.errorKey.value = '';
    this.editing.value = NEW_ROW;
  }

  /** @param {ArtWork} work */
  open(work) {
    this.errorKey.value = '';
    this.editing.value = work.id;
  }

  close() {
    this.editing.value = -1;
  }

  /** @param {ArtWork} work */
  discard(work) {
    this.busyId.value = work.id;
    this.errorKey.value = '';
    void inject(ART)
      .remove(work.id)
      .catch((cause) => {
        this.errorKey.value = failureKey(cause);
      })
      .finally(() => {
        this.busyId.value = -1;
      });
  }
}

await defineComponent({
  tag: 'art-page',
  element: ArtPage,
  module: import.meta.url,
  uses: [EditOutlet, PixelCover],
});
