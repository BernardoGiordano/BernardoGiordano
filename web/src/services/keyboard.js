import {
  currentPath,
  loadPreference,
  navigate,
  navigationSettled,
  resolvedTheme,
  savePreference,
  setTheme,
  signal,
  token,
} from '@srljs/core';

import { TABS, tabAt } from '../tabs.js';

/** @import { EditMode } from './edit-mode.js' */

/** @type {import('@core/foundation/types.js').InjectionToken<Keyboard>} */
export const KEYBOARD = token('Keyboard');

/**
 * What `j` and `k` move by: a page's items, or a post's headings. An item is marked
 * `data-item` with the name the bar shows for it.
 */
const STOPS = '[data-item], md-body :is(h2, h3)';

/** Where a key is a letter to write rather than a command. */
const WRITING = 'form, input, textarea, select, [contenteditable]';

/** The preference this module keeps, under srl's preference store. */
const PREFERENCE = /** @type {const} */ (['keyboard', 'single-keys']);

/**
 * The site's keys. One letter each and no modifier, so none of them shadows the
 * browser or the system.
 *
 * - They move the real focus. Enter, a screen reader and the focus ring then agree on
 *   what is selected, and Tab carries on from there.
 * - They stay out of forms and dialogs, and out of the page while an editor is open.
 * - The list of keys can switch the letters off, for somebody who dictates or whose
 *   hand rests on the keyboard.
 */
export class Keyboard {
  #editMode;

  /** False once the reader switched the single letters off. */
  letters = signal(loadPreference(...PREFERENCE) !== false);

  /** True while the list of keys is on screen. */
  helpOpen = signal(false);

  /** What the focus is on, as the bar's path shows it, or ''. */
  selected = signal('');

  /** @param {EditMode} editMode */
  constructor(editMode) {
    this.#editMode = editMode;
  }

  /** @param {boolean} on */
  setLetters(on) {
    this.letters.value = on;
    savePreference(...PREFERENCE, on);
  }

  /** @param {KeyboardEvent} event */
  press(event) {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target instanceof Element && event.target.closest(WRITING) !== null) return;
    if (document.querySelector('dialog[open], .edit-panel') !== null) return;

    if (this.#run(event)) event.preventDefault();
  }

  /** @param {FocusEvent} event */
  focus(event) {
    const stop = event.target instanceof Element ? event.target.closest(STOPS) : null;
    this.selected.value = stop === null ? '' : nameOf(stop);
  }

  /**
   * @param {KeyboardEvent} event
   * @returns {boolean} whether the key did something
   */
  #run(event) {
    const { key, repeat } = event;

    if (key === 'Escape') return this.#release() || this.#up();
    if (key === 'ArrowDown') return this.#arrow(1);
    if (key === 'ArrowUp') return this.#arrow(-1);
    if (!this.letters.value) return false;

    // A held key walks a list, and does everything else once.
    if (key === 'j') return this.#step(1);
    if (key === 'k') return this.#step(-1);
    if (repeat) return false;

    const tab = TABS[Number(key) - 1];
    if (tab !== undefined) return go(tab.path);

    switch (key) {
      case 'h':
        return this.#tab(-1);
      case 'l':
        return this.#tab(1);
      case 'o':
        return this.#open();
      case 'u':
        return this.#up();
      case 't':
        return switchTheme();
      case 'e':
        return this.#edit();
      case '?':
        this.helpOpen.value = true;
        return true;
      default:
        return false;
    }
  }

  /** @param {-1 | 1} delta */
  #tab(delta) {
    const at = tabAt(currentPath.value);
    const next = at === -1 ? 0 : (at + delta + TABS.length) % TABS.length;
    return go(/** @type {{ path: string }} */ (TABS[next]).path);
  }

  /**
   * Select the next stop. With none selected, it is the first one on screen, so the
   * keys start from what the reader is looking at.
   *
   * @param {-1 | 1} delta
   */
  #step(delta) {
    const stops = visibleStops();
    if (stops.length === 0) return false;

    const at = stops.findIndex((stop) => stop === selectedStop());
    if (at !== -1) return select(stops[at + delta]);
    return select(delta === 1 ? stops.find(isBelowBar) ?? stops.at(-1) : stops.findLast(isAboveFold) ?? stops[0]);
  }

  /**
   * An arrow scrolls the page. It walks a list only from inside one whose rows are
   * links, and scrolls again past either end.
   *
   * @param {-1 | 1} delta
   */
  #arrow(delta) {
    return selectedStop()?.matches('.item-cover') === true && this.#step(delta);
  }

  #open() {
    const target = selectedStop()?.querySelector('.item-target');
    if (!(target instanceof HTMLElement)) return false;
    target.click();
    return true;
  }

  /** Let go of the selected stop. */
  #release() {
    if (selectedStop() === null || !(document.activeElement instanceof HTMLElement)) return false;
    document.activeElement.blur();
    return true;
  }

  /** From a post or a tag to the list it is in, with the post selected there. */
  #up() {
    const path = currentPath.value;
    const parent = TABS[tabAt(path)];
    if (parent === undefined || path === parent.path) return false;

    const left = decodeURIComponent(path.slice(path.lastIndexOf('/') + 1));
    navigate(parent.path);
    void navigationSettled().then(() => {
      if (currentPath.value !== parent.path) return;
      select(visibleStops().find((stop) => stop.getAttribute('data-item') === left));
    });
    return true;
  }

  #edit() {
    if (!this.#editMode.canEdit.value) return false;
    void this.#editMode.toggle();
    return true;
  }
}

/**
 * The other theme. A choice that matches the system goes back to following it.
 *
 * @returns {true}
 */
export function switchTheme() {
  const next = resolvedTheme.value === 'dark' ? 'light' : 'dark';
  const system = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  setTheme(next === system ? 'system' : next);
  return true;
}

/** @param {string} path @returns {true} */
function go(path) {
  if (currentPath.value !== path) navigate(path);
  return true;
}

/** @returns {Element[]} */
function visibleStops() {
  return [...document.querySelectorAll(STOPS)].filter((stop) => stop.getClientRects().length > 0);
}

/** The stop that holds the focus, or null. */
function selectedStop() {
  return document.activeElement?.closest(STOPS) ?? null;
}

/**
 * Put the focus on a stop: on its link when it has one, on itself otherwise.
 *
 * @param {Element | undefined} stop
 * @returns {boolean}
 */
function select(stop) {
  if (!(stop instanceof HTMLElement)) return false;
  const target = stop.querySelector('.item-target');

  if (target instanceof HTMLElement) {
    target.focus({ preventScroll: true });
  } else {
    stop.tabIndex = -1;
    stop.focus({ preventScroll: true });
  }
  stop.scrollIntoView({ block: 'nearest' });
  return true;
}

/** @param {Element} stop */
function nameOf(stop) {
  const item = stop.getAttribute('data-item');
  return item === null ? `#${stop.textContent ?? ''}` : `/${item}`;
}

/** @param {Element} stop */
function isBelowBar(stop) {
  return stop.getBoundingClientRect().top >= barHeight() - 1;
}

/** @param {Element} stop */
function isAboveFold(stop) {
  return stop.getBoundingClientRect().bottom <= innerHeight;
}

function barHeight() {
  return document.querySelector('.top')?.getBoundingClientRect().height ?? 0;
}
