import {
  attachRouter,
  configurePreferences,
  createMemoryStorage,
  currentPath,
  defineComponent,
  navigationSettled,
  propertySinkFor,
  resolvedTheme,
  setTheme,
  signal,
} from '@srljs/core';
import { assert, mount, present, settled, unmountAll } from '@srljs/core/testing/harness.js';

import { registerAppTemplateGlobals } from '../src/template-globals.js';
import { Keyboard } from '../src/services/keyboard.js';

/** @import { EditMode } from '../src/services/edit-mode.js' */

registerAppTemplateGlobals();

/** Pages with nothing but what the keys act on. `/blog` keeps the order of its posts. */
const PAGES = {
  projects: `<div class="item item-cover" data-item="one"><a class="item-target" href="#one">one</a></div>
    <div class="item item-cover" data-item="two"><a class="item-target" href="#two">two</a></div>`,
  art: '<div class="item" data-item="a record" ><a class="item-target" href="#r">Listen</a></div>',
  cv: '<article class="item" data-item="a job">A job</article><article class="item" data-item="another">Another</article>',
  blog: `<div class="item item-cover" data-item="first-post"><a class="item-target" href="/blog/first-post">First</a></div>
    <div class="item item-cover" data-item="second-post"><a class="item-target" href="/blog/second-post">Second</a></div>`,
  post: '<p>A post</p>',
};

/** @param {keyof typeof PAGES} name */
function page(name) {
  return defineComponent({
    tag: `keyboard-${name}`,
    module: import.meta.url,
    template: false,
    element: class extends HTMLElement {
      connectedCallback() {
        this.innerHTML = /** @type {string} */ (markupOf(PAGES[name]));
      }
    },
  });
}

/** srl's sanitizer, whose output the page's Trusted Types policy accepts. */
const markupOf = /** @type {(markup: string) => unknown} */ (propertySinkFor('template', 'innerHTML', 'keyboard-test'));

const post = await page('post');
const routes = [
  { path: 'projects', component: await page('projects') },
  { path: 'art', component: await page('art') },
  { path: 'cv', component: await page('cv') },
  { path: 'blog', component: await page('blog') },
  { path: 'blog/:slug', component: post },
  { path: '*', component: post },
];

describe('the keys', () => {
  /** @type {Keyboard} */
  let keyboard;

  /** @type {{ stop: () => void }} */
  let router;

  let edits = 0;
  const canEdit = signal(false);
  const start = location.href;

  const mode = /** @type {EditMode} */ (
    /** @type {unknown} */ ({ canEdit, toggle: () => Promise.resolve((edits += 1)) })
  );

  /** @param {KeyboardEvent} event */
  const onKey = (event) => keyboard.press(event);
  /** @param {FocusEvent} event */
  const onFocus = (event) => keyboard.focus(event);

  /**
   * One key press on whatever has the focus, as a browser sends it.
   *
   * @param {string} key
   * @param {KeyboardEventInit} [init]
   * @returns {Promise<boolean>} whether the site took the key
   */
  async function press(key, init = {}) {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    (document.activeElement ?? document.body).dispatchEvent(event);
    await navigationSettled();
    await Promise.resolve();
    return event.defaultPrevented;
  }

  function selected() {
    return document.activeElement?.closest('[data-item]')?.getAttribute('data-item') ?? '';
  }

  beforeEach(async () => {
    configurePreferences({ storage: createMemoryStorage() });
    edits = 0;
    canEdit.value = false;
    keyboard = new Keyboard(mode);
    document.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocus);

    history.replaceState(null, '', '/projects');
    const host = mount('<div><main></main></div>');
    router = await attachRouter(host, routes);
  });

  afterEach(() => {
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('focusin', onFocus);
    router.stop();
    unmountAll();
    history.replaceState(null, '', start);
    setTheme('system');
    configurePreferences();
  });

  it('open each tab by number, and the one beside', async () => {
    await press('3');
    assert.equal(currentPath.value, '/cv');
    await press('l');
    assert.equal(currentPath.value, '/blog');
    await press('l');
    assert.equal(currentPath.value, '/projects', 'the row of tabs wraps round');
    await press('h');
    assert.equal(currentPath.value, '/blog');
  });

  it('move the real focus through a list, and stop at its ends', async () => {
    await press('j');
    assert.equal(selected(), 'one');
    assert.equal(document.activeElement?.localName, 'a', 'the link itself, so Enter opens it');
    assert.equal(keyboard.selected.value, '/one', 'and the bar names it');

    await press('j');
    await press('j');
    assert.equal(selected(), 'two');
    await press('k');
    assert.equal(selected(), 'one');
  });

  it('select an item that has no link', async () => {
    await press('3');
    await press('j');
    await press('j');
    assert.equal(selected(), 'another');
    assert.equal(document.activeElement?.localName, 'article');
  });

  it('leave the arrows to the page until a list of links is selected', async () => {
    assert.notOk(await press('ArrowDown'), 'it scrolls');
    await press('j');
    assert.ok(await press('ArrowDown'));
    assert.equal(selected(), 'two');
    assert.notOk(await press('ArrowDown'), 'and scrolls again past the last one');

    await press('3');
    await press('j');
    assert.notOk(await press('ArrowDown'), 'a CV entry can be longer than the window');
  });

  it('open the selected post, and come back with it selected', async () => {
    await press('4');
    await press('j');
    await press('j');
    await press('o');
    assert.equal(currentPath.value, '/blog/second-post');

    await press('u');
    assert.equal(currentPath.value, '/blog');
    assert.equal(selected(), 'second-post');
  });

  it('let go with Escape first, and leave with the next one', async () => {
    await press('4');
    await press('j');
    await press('o');
    await press('Escape');
    assert.equal(currentPath.value, '/blog');
    assert.equal(selected(), 'first-post');

    await press('Escape');
    assert.equal(selected(), '');
    assert.notOk(await press('Escape'), 'a tab has nowhere to go back to');
  });

  it('switch the theme, and follow the system again once both agree', async () => {
    const before = resolvedTheme.value;
    await press('t');
    assert.ok(resolvedTheme.value !== before);
    await press('t');
    assert.equal(resolvedTheme.value, before);
    assert.notOk(await press('t', { repeat: true }), 'a held key does it once');
  });

  it('start editing for the owner alone', async () => {
    assert.notOk(await press('e'));
    canEdit.value = true;
    assert.ok(await press('e'));
    assert.equal(edits, 1);
  });

  it('stay out of a form, an open dialog and an open editor', async () => {
    const field = document.createElement('input');
    const panel = document.createElement('form');
    panel.append(field);
    document.body.append(panel);
    field.focus();
    for (const key of ['2', 'j', 't', 'e', '?', 'Escape']) assert.notOk(await press(key), key);
    panel.remove();

    const dialog = document.createElement('dialog');
    document.body.append(dialog);
    dialog.showModal();
    assert.notOk(await press('2'));
    dialog.remove();

    panel.className = 'edit-panel';
    document.body.append(panel);
    assert.notOk(await press('2'), 'a tab would throw the form away');
    panel.remove();
    assert.equal(currentPath.value, '/projects');
  });

  it('leave every shortcut with a modifier to the browser', async () => {
    for (const init of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { isComposing: true }]) {
      assert.notOk(await press('2', init), JSON.stringify(init));
    }
    assert.equal(currentPath.value, '/projects');
  });

  it('open the list of keys', async () => {
    assert.ok(await press('?', { shiftKey: true }));
    assert.ok(keyboard.helpOpen.value);
  });

  it('can be switched off, all but Escape and the arrows, and stay off', async () => {
    keyboard.setLetters(false);
    assert.notOk(await press('2'));
    assert.notOk(await press('j'));

    /** @type {HTMLElement} */ (present(document.querySelector('.item-target'), 'a link')).focus();
    assert.ok(await press('ArrowDown'));
    assert.ok(await press('Escape'));

    assert.notOk(new Keyboard(mode).letters.value, 'the next visit remembers');
  });
});

describe('an editor', () => {
  /** @param {HTMLElement} editor @param {string} key @param {KeyboardEventInit} [init] */
  function press(editor, key, init = {}) {
    const from = editor.contains(document.activeElement) ? document.activeElement : editor;
    from?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  }

  /** @returns {Promise<import('../src/components/link-form.js').LinkForm>} */
  async function linkForm() {
    await import('../src/components/editors.js');
    const form = /** @type {import('../src/components/link-form.js').LinkForm} */ (mount('<link-form></link-form>'));
    await settled(form);
    // The focus follows the render, on the turn after it.
    await new Promise((resolve) => setTimeout(resolve));
    return form;
  }

  afterEach(() => unmountAll());

  it('opens with the focus in its first field', async () => {
    const form = await linkForm();
    assert.equal(document.activeElement, form.querySelector('input'));
  });

  it('closes on Escape, and asks twice for one with something typed in it', async () => {
    const form = await linkForm();
    let cancelled = 0;
    form.addEventListener('cancelled', () => (cancelled += 1));

    press(form, 'Escape');
    assert.equal(cancelled, 1);

    form.form.fields.label.setValue('GitHub');
    press(form, 'Escape');
    assert.equal(cancelled, 1, 'the first press only reaches Cancel');
    assert.equal(document.activeElement, form.querySelector('[data-cancel]'));
    press(form, 'Escape');
    assert.equal(cancelled, 2);
  });

  it('saves on Ctrl or Cmd with Enter', async () => {
    const form = await linkForm();
    let saves = 0;
    form.save = () => (saves += 1);
    press(form, 'Enter', { ctrlKey: true });
    press(form, 'Enter', { metaKey: true });
    press(form, 'Enter');
    assert.equal(saves, 2);
  });
});
