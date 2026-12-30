import { assert, mount, unmountAll } from '@srljs/core/testing/harness.js';

import { keepPlace } from '../src/reading-place.js';

/** The bar's height, which is where reading starts. */
const EDGE = 50;

/**
 * A text of blocks, each `H` for a heading or `P` for a paragraph and its height.
 *
 * @param {Element} body
 * @param {ReadonlyArray<readonly ['H' | 'P', number]>} blocks
 */
function fill(body, blocks) {
  body.replaceChildren(
    ...blocks.map(([kind, height]) => {
      const element = document.createElement(kind === 'H' ? 'h2' : 'p');
      element.style.cssText = `height:${String(height)}px;margin:0`;
      return element;
    }),
  );
}

describe('the place in a text', () => {
  /** @type {Element} */
  let body;

  beforeEach(() => {
    const page = mount('<div><header></header><article></article><footer></footer></div>');
    for (const [name, height] of /** @type {const} */ ([['header', 300], ['footer', 3000]])) {
      const element = /** @type {HTMLElement} */ (page.querySelector(name));
      element.style.height = `${String(height)}px`;
    }
    body = /** @type {Element} */ (page.querySelector('article'));
    fill(body, [['P', 400], ['H', 40], ['P', 600], ['P', 200], ['H', 40], ['P', 500]]);
  });

  afterEach(() => {
    unmountAll();
    scrollTo(0, 0);
  });

  /** @param {number} index @param {number} px how far into the block */
  const readTo = (index, px) => {
    scrollBy(0, (body.children[index]?.getBoundingClientRect().top ?? 0) + px - EDGE);
  };

  /** @param {number} index @returns {number} how far into the block the reader is, in pixels */
  const into = (index) => Math.round(EDGE - (body.children[index]?.getBoundingClientRect().top ?? 0));

  it('is as far through the same paragraph, however long that is', () => {
    readTo(2, 300);
    const restore = keepPlace(body, EDGE);
    fill(body, [['P', 700], ['H', 60], ['P', 400], ['P', 100], ['H', 40], ['P', 900]]);
    restore();

    assert.equal(into(2), 200);
  });

  it('stays in its section when an earlier one has another number of paragraphs', () => {
    readTo(5, 250);
    const restore = keepPlace(body, EDGE);
    fill(body, [['P', 100], ['P', 100], ['H', 40], ['P', 600], ['H', 40], ['P', 800]]);
    restore();

    assert.equal(into(5), 400);
  });

  it('is the last paragraph of a section that is shorter now', () => {
    readTo(3, 100);
    const restore = keepPlace(body, EDGE);
    fill(body, [['P', 400], ['H', 40], ['P', 600], ['H', 40], ['P', 500]]);
    restore();

    assert.equal(into(2), 300);
  });

  it('does not move a reader who has not started, or who is past the end', () => {
    scrollTo(0, 120);
    const top = keepPlace(body, EDGE);
    fill(body, [['P', 900]]);
    scrollTo(0, 0);
    top();
    assert.equal(scrollY, 120);

    const past = () => Math.round(body.getBoundingClientRect().bottom);
    scrollBy(0, past() + 200);
    const before = past();
    const end = keepPlace(body, EDGE);
    fill(body, [['P', 1500]]);
    end();
    assert.equal(past(), before);
  });
});
