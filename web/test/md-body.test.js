import { assert } from '@srljs/core/testing/harness.js';

import '../src/components/md-body.js';

/** @import { MdBody } from '../src/components/md-body.js' */

/**
 * A detached md-body showing `markdown`. Detached, so a lazy image never loads.
 * The parser loads lazily and the element exposes no promise, so this waits for
 * the first child.
 *
 * @param {string} markdown
 * @returns {Promise<MdBody>}
 */
async function render(markdown) {
  const element = /** @type {MdBody} */ (document.createElement('md-body'));
  element.markdown = markdown;
  const deadline = Date.now() + 5000;
  while (element.childElementCount === 0) {
    if (Date.now() > deadline) throw new Error('md-body rendered nothing within 5 s.');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return element;
}

describe('md-body', () => {
  // The suite enforces Trusted Types with srl's policies only, as the build's
  // CSP does, so rendering at all proves the write goes through srl's sink.
  it('writes sanitized markup under Trusted Types', async () => {
    const element = await render(
      'Text\n\n<script>window.mdBodyRan = true</script>\n\n' +
        '<img src="/media/x.webp" onerror="window.mdBodyRan = true">\n\n' +
        '<p style="position: fixed; color: red">styled</p>',
    );

    assert.equal(element.querySelector('script'), null);
    assert.notOk(element.querySelector('img')?.hasAttribute('onerror'));
    const styled = /** @type {HTMLElement} */ (element.querySelector('p[style]'));
    assert.equal(styled.style.position, '');
    assert.equal(styled.style.color, 'red');
    assert.equal(/** @type {Record<string, unknown>} */ (/** @type {unknown} */ (window)).mdBodyRan, undefined);
  });

  it('prefixes an id the post writes', async () => {
    const element = await render('<span id="createElement">x</span>');

    assert.equal(element.querySelector('span')?.id, 'user-content-createElement');
  });

  it('opens a link off the site in a new tab', async () => {
    const element = await render('[out](https://example.com) and [in](/blog)');
    const [out, inside] = element.querySelectorAll('a');

    assert.equal(out?.getAttribute('target'), '_blank');
    assert.equal(out?.getAttribute('rel'), 'noopener noreferrer');
    assert.notOk(inside?.hasAttribute('target'));
  });

  it('frames an image with its size and caption, loading lazily', async () => {
    const element = await render('![A cat](/media/cat.webp#small "On the wall")');
    const image = /** @type {HTMLImageElement} */ (element.querySelector('figure .md-frame img'));

    assert.equal(image.getAttribute('src'), '/media/cat.webp');
    assert.equal(image.getAttribute('loading'), 'lazy');
    assert.equal(image.getAttribute('decoding'), 'async');
    assert.ok(element.querySelector('.md-frame')?.classList.contains('md-img-small'));
    assert.equal(element.querySelector('figcaption')?.textContent, 'On the wall');
  });

  it('links a footnote and its note both ways', async () => {
    const element = await render('Claim[^1].\n\n[^1]: The source.');
    const marker = element.querySelector('sup.md-fn-ref');
    const note = element.querySelector('.md-footnotes li');

    assert.equal(marker?.id, 'md-fnref-1');
    assert.equal(marker?.querySelector('a')?.getAttribute('href'), '#md-fn-1');
    assert.equal(note?.id, 'md-fn-1');
    assert.equal(note?.querySelector('a.md-fn-back')?.getAttribute('href'), '#md-fnref-1');
  });
});
