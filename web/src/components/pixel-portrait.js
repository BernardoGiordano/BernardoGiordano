import { SignalElement, defineComponent } from '@srljs/core';

/** @import { PortraitPixels } from '../services/types.js' */

/** An 8 by 8 Bayer matrix: the order in which the cells of a tile light up. */
// prettier-ignore
const BAYER = [
  0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26,
  12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
  3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25,
  15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
];

/** The brightest value of a map, which holds one character a cell from '0' up. */
const LEVELS = 63;
const ZERO = 48;

/** A cell the page shows through, a space in the map. */
const BARE = -1;

const STEPS = 5;

/** How long the picture takes to gather, and the pause between two frames. */
const GATHER_MS = 1800;
const FRAME_MS = { busy: 32, idle: 110 };

/**
 * The portrait, drawn one pixel a cell from its brightness map. It gathers out of
 * noise, keeps a faint shimmer, and lights up under the pointer. It brings its own dark
 * ground, so it is the same picture in both themes.
 *
 * The still under the canvas is that picture, for a page whose script is late. It goes
 * once the canvas draws. `live` is a custom state and not an attribute, because a
 * prerendered document would carry the attribute without the drawing.
 */
export class PixelPortrait extends SignalElement {
  static properties = {
    pixels: { attribute: false },
  };

  /** @type {PortraitPixels | null} */
  pixels = null;

  #internals = typeof this.attachInternals === 'function' ? this.attachInternals() : null;

  /** @type {{ cells: Int8Array, grain: Float32Array } | null} */
  #map = null;

  /** The ground and the five steps over it, each as red, green and blue. */
  #ramp = [[0]];

  /** When the picture began to gather. */
  #born = 0;

  /** The pointer's light, in cells, on its way to where the pointer is. */
  #light = { x: 0, y: 0, power: 0, toX: 0, toY: 0, toPower: 0 };

  #frame = 0;
  #seen = true;

  /** @type {MediaQueryList | null} */
  #calm = null;

  onMount() {
    this.#calm = matchMedia('(prefers-reduced-motion: reduce)');
    const signal = this.lifetime;

    const stage = this.closest('.hero') ?? this;
    stage.addEventListener('pointermove', (event) => this.#follow(/** @type {PointerEvent} */ (event)), { signal });
    stage.addEventListener('pointerleave', () => (this.#light.toPower = 0), { signal });

    const seen = new IntersectionObserver(([entry]) => {
      this.#seen = entry?.isIntersecting ?? true;
      this.#start();
    });
    seen.observe(this);
    signal.addEventListener('abort', () => seen.disconnect());
  }

  onDestroy() {
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
  }

  /** @param {Map<PropertyKey, unknown>} changed */
  updated(changed) {
    super.updated(changed);
    if (changed.has('pixels')) void this.#load();
  }

  async #load() {
    const url = this.pixels?.map;
    this.#map = null;
    this.#internals?.states.delete('live');
    if (url === undefined || this.#context === null) return;

    try {
      const response = await fetch(url, { signal: this.lifetime });
      if (!response.ok) return;
      const { cells } = /** @type {{ cells: string }} */ (await response.json());
      if (this.pixels?.map !== url) return;
      this.#map = {
        cells: Int8Array.from(cells, (cell) => Math.max(BARE, cell.charCodeAt(0) - ZERO)),
        grain: Float32Array.from(cells, () => Math.random()),
      };
    } catch {
      // The still stays.
      return;
    }

    // A still already on screen has shown the picture, so it does not gather again.
    this.#born = performance.now() - (this.#isStillShown ? GATHER_MS : 0);
    this.#ramp = this.#readRamp();
    this.#paint(this.#born);
    this.#internals?.states.add('live');
    this.#start();
  }

  #start() {
    if (this.#frame !== 0 || this.#map === null || !this.#seen || this.#calm?.matches === true) return;
    let last = 0;

    /** @param {number} now */
    const step = (now) => {
      this.#frame = 0;
      if (!this.#seen || !this.isConnected) return;
      this.#frame = requestAnimationFrame(step);

      const busy = now - this.#born < GATHER_MS + 100 || this.#light.power > 0.02 || this.#light.toPower > 0;
      if (now - last < (busy ? FRAME_MS.busy : FRAME_MS.idle)) return;
      last = now;
      this.#paint(now);
    };
    this.#frame = requestAnimationFrame(step);
  }

  /** @param {number} now */
  #paint(now) {
    const context = this.#context;
    const map = this.#map;
    const pixels = this.pixels;
    if (context === null || map === null || pixels === null) return;

    const { columns, rows } = pixels;
    const { cells, grain } = map;
    const image = context.createImageData(columns, rows);
    const out = image.data;
    const calm = this.#calm?.matches === true;
    const gathered = calm ? 1 : Math.min(1, (now - this.#born) / GATHER_MS);
    const beat = Math.floor(now / FRAME_MS.idle);

    const light = this.#light;
    light.x += (light.toX - light.x) * 0.22;
    light.y += (light.toY - light.y) * 0.22;
    light.power += (light.toPower - light.power) * 0.14;

    for (let y = 0, i = 0; y < rows; y++) {
      for (let x = 0; x < columns; x++, i++) {
        const cell = cells[i] ?? BARE;
        if (cell === BARE) continue;
        const level = cell / LEVELS;
        const seed = grain[i] ?? 0;
        let value = level;
        let settled = 1;

        if (gathered < 1) {
          settled = Math.max(0, Math.min(1, gathered * 1.7 - seed * 0.7));
          const noise = level > 0.03 ? 0.3 * ((seed * 97 + beat * 0.37) % 1) * Math.min(1, gathered * 3) : 0;
          value = level * settled + noise * (1 - settled);
        } else if (!calm && level > 0.02 && level < 0.45 && (seed * 1000 + beat) % 47 < 1) {
          value += 0.14;
        }

        if (light.power > 0.02) {
          const near = 1 - ((x - light.x) ** 2 + (y - light.y) ** 2) / 1300;
          if (near > 0) value += near * near * light.power * (0.09 + level * 0.5);
        }

        const threshold = ((BAYER[(y & 7) * 8 + (x & 7)] ?? 0) + 0.5) / 64;
        const step = Math.min(STEPS, Math.floor(value * STEPS + threshold));
        const colour = this.#ramp[step];
        if (colour === undefined || (step === 0 && settled < 0.5)) continue;
        const at = i * 4;
        out[at] = colour[0] ?? 0;
        out[at + 1] = colour[1] ?? 0;
        out[at + 2] = colour[2] ?? 0;
        out[at + 3] = 255;
      }
    }
    context.putImageData(image, 0, 0);
  }

  /** @param {PointerEvent} event */
  #follow(event) {
    const canvas = this.#canvas;
    if (event.pointerType !== 'mouse' || canvas === null || this.pixels === null) return;
    const box = canvas.getBoundingClientRect();
    this.#light.toX = ((event.clientX - box.left) / box.width) * this.pixels.columns;
    this.#light.toY = ((event.clientY - box.top) / box.height) * this.pixels.rows;
    this.#light.toPower = 1;
  }

  /**
   * `--site-pixel-0` to `-5`. A custom property reads back as it was written, so each
   * colour goes through `color`.
   */
  #readRamp() {
    const canvas = this.#canvas;
    if (canvas === null) return [[0]];
    const ramp = Array.from({ length: STEPS + 1 }, (_, step) => {
      canvas.style.color = `var(--site-pixel-${String(step)})`;
      return (getComputedStyle(canvas).color.match(/\d+/gu) ?? []).map(Number);
    });
    canvas.removeAttribute('style');
    return ramp;
  }

  get #isStillShown() {
    const still = this.querySelector('img');
    return still !== null && still.complete && getComputedStyle(still).opacity !== '0';
  }

  get #canvas() {
    const canvas = this.querySelector('canvas');
    return canvas instanceof HTMLCanvasElement ? canvas : null;
  }

  /** Null where there is no canvas to draw on, as in the Node renderer. */
  get #context() {
    return this.#canvas?.getContext?.('2d') ?? null;
  }
}

await defineComponent({ tag: 'pixel-portrait', element: PixelPortrait, module: import.meta.url });
