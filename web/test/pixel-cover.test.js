import { assert, mount, settled, unmountAll } from '@srljs/core/testing/harness.js';

import '../src/components/pixel-cover.js';

/** @import { PixelCover } from '../src/components/pixel-cover.js' */

const PIXELS = {
  url: '/favicon.svg',
  mask: '/media/covers/x.webp',
  frames: 24,
  columns: 84,
  rows: 84,
  spill: 42,
  ground: '',
};

describe('pixel-cover', () => {
  /** @type {HTMLLinkElement} */
  let styles;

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

  afterEach(unmountAll);

  /** @param {PixelCover['pixels']} pixels */
  async function cover(pixels) {
    const element = /** @type {PixelCover} */ (mount('<pixel-cover></pixel-cover>'));
    element.pixels = pixels;
    element.src = '/favicon.svg';
    await settled(element);
    return element;
  }

  /**
   * @param {PixelCover} element
   * @param {string} selector
   */
  function styleOf(element, selector) {
    return getComputedStyle(/** @type {Element} */ (element.querySelector(selector)));
  }

  it('cuts the still and the photograph with one mask', async () => {
    const element = await cover(PIXELS);

    for (const layer of ['.cover-pixels', '.cover-whole']) {
      assert.includes(styleOf(element, layer).maskImage, PIXELS.mask);
    }
    assert.equal(styleOf(element, '.cover-pixels').maskPosition, '100% 0%');
    assert.equal(styleOf(element, '.cover-whole').maskPosition, '0% 0%');
  });

  it('moves both layers to the same frame', async () => {
    const element = await cover(PIXELS);
    const box = /** @type {HTMLElement} */ (element.querySelector('.cover'));
    box.style.transition = 'none';
    box.style.setProperty('--frame', 'calc(var(--frames) - 1)');

    assert.equal(styleOf(element, '.cover').getPropertyValue('--frame'), '23');
    assert.equal(styleOf(element, '.cover-pixels').maskPosition, '100% 100%');
    assert.equal(styleOf(element, '.cover-whole').maskPosition, '0% 100%');
  });

  it('shows the still alone when it has no mask', async () => {
    const element = await cover({ ...PIXELS, mask: '' });

    assert.equal(styleOf(element, '.cover-pixels').maskImage, 'none');
    assert.includes(styleOf(element, '.cover-whole').maskImage, 'gradient');
  });

  it('shows a picture without pixels as it is', async () => {
    const element = await cover(null);

    assert.notOk(element.querySelector('.cover'));
    assert.ok(element.querySelector('.cover-plain'));
  });
});
