import { configureClock, createManualClock } from '@srljs/core';
import { assert } from '@srljs/core/testing/harness.js';

import { keepPrinting, noteFirstPrint, printPage } from '../src/entrance.js';

/** @import { ManualClock } from '@core/foundation/types.js' */

function played() {
  return Number.parseFloat(document.documentElement.style.getPropertyValue('--played'));
}

describe('entrance', () => {
  /** @type {ManualClock} */
  let clock;

  /** @type {AbortController} */
  let page;

  beforeEach(() => {
    clock = createManualClock();
    configureClock({ clock });
    page = new AbortController();
  });

  afterEach(() => {
    page.abort();
    configureClock();
    document.documentElement.style.removeProperty('--played');
  });

  it('prints a page from the start, and what it adds later not at all', () => {
    noteFirstPrint();
    printPage(page.signal);
    assert.equal(played(), 0);

    clock.flush();
    assert.ok(played() > 5000, 'longer than any page takes');
  });

  it('forgets a page that left before it had printed', () => {
    printPage(page.signal);
    page.abort();
    assert.equal(clock.pending, 0);
  });

  it('leaves a document that had finished printing as it is', () => {
    const line = document.createElement('p');
    line.className = 'print';
    document.body.append(line);

    noteFirstPrint();
    line.remove();
    printPage(page.signal);
    assert.ok(played() > 5000);
  });

  it('carries on from where a prerendered document had got to, once', async () => {
    const line = document.createElement('p');
    line.className = 'print';
    line.textContent = 'printed by the document';
    line.style.animation = 'print 2s';
    const sheet = document.createElement('style');
    sheet.textContent = '@keyframes print { from { opacity: 0 } }';
    document.body.append(sheet, line);
    await line.getAnimations()[0]?.ready;
    const [animation] = line.getAnimations();
    if (animation) animation.currentTime = 400;

    noteFirstPrint();
    keepPrinting();
    assert.ok(played() >= 400, 'the shell moved the line');

    line.remove();
    printPage(page.signal);
    assert.ok(played() >= 400 && played() < 2000, String(played()));

    printPage(page.signal);
    assert.equal(played(), 0, 'the next page is new');
    sheet.remove();
  });
});
