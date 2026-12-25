import { SignalElement, defineComponent } from '@srljs/core';

/** @import { CoverPixels } from '../services/types.js' */

/**
 * A cover that breaks into pixels along one side, and comes together cell by cell under
 * the pointer or the focus. The backend draws the broken one and the mask that site.css
 * plays between the two. A picture it did not store has neither, and shows as it is.
 */
export class PixelCover extends SignalElement {
  static properties = {
    pixels: { attribute: false },
    src: { type: String },
    srcset: { type: String },
    alt: { type: String },
    flip: { type: Boolean },
    eager: { type: Boolean },
  };

  /** @type {CoverPixels | null} */
  pixels = null;

  src = '';
  srcset = '';
  alt = '';

  /** Break along the left side instead of the right. */
  flip = false;

  /** For a cover the page opens on. */
  eager = false;

  get loading() {
    return this.eager ? 'eager' : 'lazy';
  }

  get mask() {
    return this.pixels?.mask ? `url("${this.pixels.mask}")` : null;
  }

  /** The picture's own width, without the pixels beside it. */
  get sizes() {
    return `${String((this.pixels?.columns ?? 84) * 4)}px`;
  }
}

await defineComponent({ tag: 'pixel-cover', element: PixelCover, module: import.meta.url });
