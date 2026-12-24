import { provide } from '@srljs/core';
import { assert, mount, settled, unmountAll } from '@srljs/core/testing/harness.js';

import { registerAppTemplateGlobals } from '../src/template-globals.js';
import { AppRoot } from '../src/app-root.js';
import { CONTENT } from '../src/services/content-service.js';

registerAppTemplateGlobals();

/** One task, so the entry navigation has run its resolvers. */
function flush() {
  return new Promise((resolve) => setTimeout(resolve));
}

/**
 * The shell renders, and it renders the outlet the router looks for.
 *
 * It is here because a shell that throws during its first update takes the whole
 * site with it and nothing else in this repository would notice. `srl check
 * templates` reads bindings against the class and passes on a name the class
 * has; the build emits an artifact either way. Only a render finds a member that
 * collides with one of Lit's — `updated` is called with the changed properties
 * after every render, so a field of that name is a TypeError on the first paint
 * and on no earlier step.
 *
 * Every route here sits under the shell, whose data is part of the entry
 * navigation, so a /site that does not answer leaves no page to show.
 */
describe('app-root', () => {
  /** @type {unknown[]} */
  let logged = [];
  const consoleError = console.error;

  beforeEach(() => {
    logged = [];
    console.error = (cause) => logged.push(cause);
    provide(CONTENT, () => /** @type {import('../src/services/content-service.js').ContentService} */ (
      /** @type {unknown} */ ({ load: () => Promise.reject(new Error('offline')) })
    ));
  });

  afterEach(() => {
    unmountAll();
    console.error = consoleError;
  });

  it('completes a render cycle and offers the router its outlet', async () => {
    const element = /** @type {AppRoot} */ (mount('<app-root></app-root>'));
    await settled(element);

    assert.ok(element.querySelector('[data-outlet]'), 'the outlet attachRouter queries for');
    assert.equal(element.querySelectorAll('.build-notice').length, 0, 'no banner before a release moves');
  });

  it('offers a reload when the entry navigation fails', async () => {
    const element = /** @type {AppRoot} */ (mount('<app-root></app-root>'));
    await flush();
    await settled(element);

    assert.ok(element.startFailed.value);
    assert.ok(element.querySelector('[role="alert"] button'), 'the reload button');
    assert.equal(logged.length, 1, 'and the cause reaches the console');
  });
});
