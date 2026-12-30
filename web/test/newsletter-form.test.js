import { API_CLIENT, ApiError, provide, signal } from '@srljs/core';
import { assert, mount, present, settled, unmountAll } from '@srljs/core/testing/harness.js';

import { registerAppTemplateGlobals } from '../src/template-globals.js';
import '../src/components/newsletter-form.js';
import { CONTENT } from '../src/services/content-service.js';

/** @import { ApiClient } from '@srljs/core' */
/** @import { NewsletterForm } from '../src/components/newsletter-form.js' */

registerAppTemplateGlobals();

/** One task, so every promise the signup chained has settled. */
function flush() {
  return new Promise((resolve) => setTimeout(resolve));
}

describe('newsletter-form', () => {
  /** @type {unknown[]} */
  let sent = [];

  /** @type {() => Promise<unknown>} */
  let answer = () => Promise.resolve({ accepted: true });

  const offered = signal(true);

  beforeEach(() => {
    sent = [];
    answer = () => Promise.resolve({ accepted: true });
    offered.value = true;
    provide(CONTENT, () => /** @type {import('../src/services/content-service.js').ContentService} */ (
      /** @type {unknown} */ ({ newsletter: offered })
    ));
    provide(API_CLIENT, () => /** @type {ApiClient} */ (/** @type {unknown} */ ({
      /** @param {string} path @param {unknown} body */
      post(path, body) {
        sent.push([path, body]);
        return answer();
      },
    })));
  });

  afterEach(() => {
    unmountAll();
  });

  async function form() {
    const element = /** @type {NewsletterForm} */ (mount('<newsletter-form></newsletter-form>'));
    await settled(element);
    return element;
  }

  /** @param {NewsletterForm} element @param {string} email */
  async function signUp(element, email) {
    const field = /** @type {HTMLInputElement} */ (present(element.querySelector('input'), 'the field'));
    field.value = email;
    /** @type {HTMLButtonElement} */ (present(element.querySelector('button'), 'the button')).click();
    await flush();
    await settled(element);
    return { field, status: present(element.querySelector('[role="status"]'), 'the message') };
  }

  it('draws nothing until there is a newsletter', async () => {
    offered.value = false;
    const element = await form();
    assert.equal(element.querySelector('form'), null);

    offered.value = true;
    await settled(element);
    assert.ok(element.querySelector('form a[href="/privacy"]'), 'with the notice beside the field');
  });

  // A prerendered page can send the form before its script runs.
  it('gives the field no name, so a plain submit puts no address in the URL', async () => {
    const element = await form();
    const plain = present(element.querySelector('form'), 'the form');
    const field = /** @type {HTMLInputElement} */ (present(element.querySelector('input'), 'the field'));
    field.value = 'ulisse@example.com';

    assert.sameArray([...new FormData(plain).keys()], []);
  });

  it('sends the address, clears the field and says what comes next', async () => {
    const { field, status } = await signUp(await form(), 'ulisse@example.com');

    assert.equal(JSON.stringify(sent), JSON.stringify([['/newsletter', { email: 'ulisse@example.com' }]]));
    assert.equal(field.value, '');
    assert.equal(status.textContent, 'newsletter.sent');
    assert.notOk(status.classList.contains('edit-error'));
  });

  it('sends nothing the browser can see is not an address', async () => {
    await signUp(await form(), 'ulisse');
    assert.equal(sent.length, 0);
  });

  it('says which failure it was, and keeps what was typed', async () => {
    const element = await form();
    const failures = /** @type {const} */ ([
      [422, 'newsletter.invalid'],
      [429, 'newsletter.tooMany'],
      [502, 'newsletter.failed'],
    ]);
    for (const [status, message] of failures) {
      answer = () => Promise.reject(Object.assign(Object.create(ApiError.prototype), { status }));
      const shown = await signUp(element, 'ulisse@example.com');
      assert.equal(shown.status.textContent, message);
      assert.ok(shown.status.classList.contains('edit-error'));
      assert.equal(shown.field.value, 'ulisse@example.com');
    }

    answer = () => Promise.reject(new TypeError('offline'));
    assert.equal((await signUp(element, 'ulisse@example.com')).status.textContent, 'newsletter.failed');
  });
});
