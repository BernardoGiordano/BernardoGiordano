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
} from '@srljs/core';
import { assert, mount, present, settled, unmountAll } from '@srljs/core/testing/harness.js';

import { registerAppTemplateGlobals } from '../src/template-globals.js';
import { Keyboard } from '../src/services/keyboard.js';
import { switchTheme } from '../src/theme.js';

registerAppTemplateGlobals();

/**
 * Pages with nothing but what the keys act on. The arrows go by where things are, so
 * `data-at` puts each at its own left and top. The sanitizer lets no button through, so
 * `data-button` stands for one.
 */
const PAGES = {
  projects: `
    <div class="item-cover" data-item="one">
      <a class="item-target" href="#one" data-at="20 100">one</a><a href="#one-star" data-at="300 103">one star</a>
    </div>
    <div class="item-cover" data-item="two"><a class="item-target" href="#two" data-at="20 160">two</a></div>
    <div class="item-cover" data-item="three">
      <a class="item-target" href="#three" data-at="20 220">three</a><a href="#three-star" data-at="300 223">three star</a>
    </div>`,
  cv: '<p data-at="20 100">A long read</p><span data-button="on" data-at="20 4000">mail</span>',
  blog: `
    <div class="item-cover" data-item="first-post"><a class="item-target" href="/blog/first-post" data-at="20 100">first</a></div>
    <div class="item-cover" data-item="second-post"><a class="item-target" href="/blog/second-post" data-at="20 160">second</a></div>`,
  post: `
    <a href="/blog" data-at="20 100">back</a>
    <p data-at="20 160"><a href="#wraps">a link<br />on two lines</a> <a href="#beside">beside its end</a></p>
    <span data-button="off" data-at="20 230">switched off</span>`,
};

/** srl's sanitizer, whose output the page's Trusted Types policy accepts. */
const markupOf = /** @type {(markup: string) => unknown} */ (propertySinkFor('template', 'innerHTML', 'keyboard-test'));

/** @param {keyof typeof PAGES} name */
function page(name) {
  return defineComponent({
    tag: `keyboard-${name}`,
    module: import.meta.url,
    template: false,
    element: class extends HTMLElement {
      connectedCallback() {
        this.innerHTML = /** @type {string} */ (markupOf(PAGES[name]));
        for (const place of this.querySelectorAll('[data-button]')) {
          const button = document.createElement('button');
          button.textContent = place.textContent;
          button.disabled = place.getAttribute('data-button') === 'off';
          button.setAttribute('data-at', place.getAttribute('data-at') ?? '');
          place.replaceWith(button);
        }
        for (const element of this.querySelectorAll('[data-at]')) {
          const [left, top] = (element.getAttribute('data-at') ?? '').split(' ');
          if (element instanceof HTMLElement) {
            element.style.cssText = `position:absolute;margin:0;white-space:nowrap;left:${left}px;top:${top}px`;
          }
        }
      }
    },
  });
}

/** The bar and the outlet as the shell has them. The real bar marks the tab on screen itself. */
function mountShell() {
  const shell = mount(`<div>
    <header class="top"><nav class="tabs">
      <a href="/projects">Projects</a> <a href="/cv">CV</a> <a href="/blog">Blog</a>
    </nav></header>
    <main></main>
  </div>`);
  const bar = present(shell.querySelector('header'), 'the bar');
  bar.style.cssText = 'position:fixed;top:0;left:0;height:60px;width:100%';
  return shell;
}

const post = await page('post');
const routes = [
  { path: 'projects', component: await page('projects') },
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

  const start = location.href;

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
    for (const tab of document.querySelectorAll('.tabs a')) {
      if (currentPath.value.startsWith(tab.getAttribute('href') ?? '')) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    }
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    (document.activeElement ?? document.body).dispatchEvent(event);
    await navigationSettled();
    await Promise.resolve();
    return event.defaultPrevented;
  }

  /** The text of what has the focus, or '' when nothing does. */
  function focused() {
    const active = document.activeElement;
    return active === document.body ? '' : (active?.textContent ?? '').trim();
  }

  /** Enter, which the browser turns into a click. */
  async function enter() {
    if (document.activeElement instanceof HTMLElement) document.activeElement.click();
    await navigationSettled();
    await Promise.resolve();
  }

  beforeEach(async () => {
    keyboard = new Keyboard();
    document.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocus);

    history.replaceState(null, '', '/projects');
    router = await attachRouter(mountShell(), routes);
  });

  afterEach(() => {
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('focusin', onFocus);
    router.stop();
    unmountAll();
    scrollTo(0, 0);
    history.replaceState(null, '', start);
  });

  it('start from the first link under the bar, and go down a row at a time', async () => {
    assert.ok(await press('ArrowDown'));
    assert.equal(focused(), 'one');
    assert.equal(document.activeElement?.localName, 'a', 'the link itself, so Enter opens it');
    assert.equal(keyboard.selected.value, '/one', 'and the bar names it');

    await press('ArrowDown');
    await press('ArrowDown');
    assert.equal(focused(), 'three');
    assert.notOk(await press('ArrowDown'), 'the page scrolls past the last one');
    await press('ArrowUp');
    assert.equal(focused(), 'two');
  });

  it('go sideways along a row, and stay in the column on the next', async () => {
    await press('ArrowDown');
    await press('ArrowRight');
    assert.equal(focused(), 'one star');
    assert.notOk(await press('ArrowRight'), 'nothing is beside the last one');

    await press('ArrowDown');
    assert.equal(focused(), 'two', 'a row with one link has one place to go');
    await press('ArrowUp');
    await press('ArrowRight');
    await press('ArrowLeft');
    assert.equal(focused(), 'one');
  });

  it('reach the bar from the top of the page, at the tab on screen', async () => {
    await press('ArrowDown');
    await press('ArrowUp');
    assert.equal(focused(), 'Projects');
    await press('ArrowRight');
    assert.equal(focused(), 'CV');
    await press('ArrowDown');
    assert.equal(focused(), 'one', 'and come back into the page');
  });

  it('start in the bar when the first press is sideways', async () => {
    assert.ok(await press('ArrowRight'));
    assert.equal(focused(), 'Projects');
  });

  it('scroll where no link is near, and pick one up when it comes', async () => {
    await press('ArrowRight');
    await press('ArrowRight');
    await enter();
    assert.equal(currentPath.value, '/cv');

    assert.notOk(await press('ArrowDown'), 'the button is thousands of pixels away');
    scrollTo(0, 4000 - innerHeight);
    assert.ok(await press('ArrowDown'));
    assert.equal(focused(), 'mail');

    assert.notOk(await press('ArrowUp'), 'the bar is not above the middle of a page');
  });

  it('leave a wrapped link from its last line, and pass over what is switched off', async () => {
    await press('ArrowRight');
    await press('ArrowRight');
    await press('ArrowRight');
    await enter();
    await press('ArrowDown');
    await enter();
    assert.equal(currentPath.value, '/blog/first-post');

    await press('ArrowDown');
    assert.equal(focused(), 'back');
    await press('ArrowDown');
    assert.equal(document.activeElement?.getAttribute('href'), '#wraps');
    await press('ArrowRight');
    assert.equal(focused(), 'beside its end');
    const off = present(document.querySelector('button:disabled'), 'the button under it');
    assert.notOk(await press('ArrowDown'), off.textContent ?? '');
  });

  for (const key of ['q', 'Escape']) {
    it(`go out with ${key}: from a post to its place in the list, to the bar, to nothing`, async () => {
      await press('ArrowRight');
      await press('ArrowRight');
      await press('ArrowRight');
      await enter();
      await press('ArrowDown');
      await press('ArrowDown');
      await enter();
      assert.equal(currentPath.value, '/blog/second-post');

      await press(key);
      assert.equal(currentPath.value, '/blog');
      assert.equal(focused(), 'second');

      assert.notOk(await press(key, { repeat: true }), 'a held key goes out once');
      await press(key);
      assert.equal(focused(), 'Blog');
      await press(key);
      assert.equal(focused(), '');
      assert.notOk(await press(key), 'there is nowhere further out');
    });
  }

  it('leave every other key alone', async () => {
    for (const key of ['1', 'j', 'k', 'h', 'l', 'o', 'u', 't', 'e', '?']) assert.notOk(await press(key), key);
    assert.equal(currentPath.value, '/projects');
    assert.equal(focused(), '');
  });

  it('stay out of a form, an open dialog and an open editor', async () => {
    const field = document.createElement('input');
    const panel = document.createElement('form');
    panel.append(field);
    document.body.append(panel);
    field.focus();
    for (const key of ['ArrowDown', 'ArrowLeft', 'q', 'Escape']) assert.notOk(await press(key), key);
    panel.remove();

    const dialog = document.createElement('dialog');
    document.body.append(dialog);
    dialog.showModal();
    assert.notOk(await press('ArrowDown'));
    dialog.remove();

    panel.className = 'edit-panel';
    document.body.append(panel);
    assert.notOk(await press('ArrowDown'), 'Enter on a tab would throw the form away');
    panel.remove();
  });

  it('leave every shortcut with a modifier to the browser', async () => {
    for (const init of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { shiftKey: true }, { isComposing: true }]) {
      assert.notOk(await press('ArrowDown', init), JSON.stringify(init));
    }
  });
});

describe('the theme switch', () => {
  beforeEach(() => configurePreferences({ storage: createMemoryStorage() }));

  afterEach(() => {
    setTheme('system');
    configurePreferences();
  });

  it('goes to the other theme and back', () => {
    const before = resolvedTheme.value;
    switchTheme();
    assert.ok(resolvedTheme.value !== before);
    switchTheme();
    assert.equal(resolvedTheme.value, before);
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
