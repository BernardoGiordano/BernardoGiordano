import { setTheme } from '@srljs/core';
import { assert, mount, settled, unmountAll } from '@srljs/core/testing/harness.js';

import '../src/components/pixel-portrait.js';

/** @import { PixelPortrait } from '../src/components/pixel-portrait.js' */

/** Two cells, one lit in each theme. 'o' is the brightest value of a map. */
const MAP = { w: 2, h: 1, dark: 'o0', light: '0o' };

/** `--site-pixel-5` of site.css. */
const BRIGHTEST = { dark: [245, 244, 255, 255], light: [41, 43, 49, 255] };
const BARE = [0, 0, 0, 0];

const { matchMedia } = window;

/** @param {PixelPortrait} portrait */
function cells(portrait) {
  const canvas = /** @type {HTMLCanvasElement} */ (portrait.querySelector('canvas'));
  const context = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
  const { data } = context.getImageData(0, 0, 2, 1);
  return [[...data.slice(0, 4)], [...data.slice(4)]];
}

describe('pixel-portrait', () => {
  /** @type {HTMLLinkElement} */
  let styles;

  /** @type {string} */
  let map;

  before(async () => {
    styles = document.createElement('link');
    styles.rel = 'stylesheet';
    styles.href = '/site.css';
    const loaded = new Promise((resolve, reject) => {
      styles.onload = resolve;
      styles.onerror = reject;
    });
    document.head.append(styles);
    await loaded;
  });

  after(() => styles.remove());

  beforeEach(() => {
    map = URL.createObjectURL(new Blob([JSON.stringify(MAP)], { type: 'application/json' }));

    // Without motion the picture is drawn whole, once per change.
    window.matchMedia = (query) =>
      query.includes('reduced-motion') ? matchMedia.call(window, 'all') : matchMedia.call(window, query);
  });

  afterEach(() => {
    unmountAll();
    window.matchMedia = matchMedia;
    URL.revokeObjectURL(map);
    setTheme('system', { persist: false });
  });

  it('changes its cells and its colours with the theme', async () => {
    setTheme('dark', { persist: false });
    const portrait = /** @type {PixelPortrait} */ (mount('<pixel-portrait></pixel-portrait>'));
    portrait.pixels = { map, dark: '/favicon.svg', light: '/favicon.svg', columns: 2, rows: 1 };
    await settled(portrait);
    while (!portrait.matches(':state(live)')) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.sameArray(cells(portrait).flat(), [...BRIGHTEST.dark, ...BARE]);

    setTheme('light', { persist: false });
    await settled(portrait);
    assert.sameArray(cells(portrait).flat(), [...BARE, ...BRIGHTEST.light]);

    setTheme('dark', { persist: false });
    await settled(portrait);
    assert.sameArray(cells(portrait).flat(), [...BRIGHTEST.dark, ...BARE]);
  });
});
