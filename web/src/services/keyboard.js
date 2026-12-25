import { currentPath, navigate, navigationSettled, signal, token } from '@srljs/core';

import { TABS, tabAt } from '../tabs.js';

/** @type {import('@core/foundation/types.js').InjectionToken<Keyboard>} */
export const KEYBOARD = token('Keyboard');

/** What the arrows move between. */
const LINKS = ':is(a[href], button:not(:disabled), [role="button"][tabindex="0"])';

/** The bar is pinned over the page, so its links are never below or above the page's. */
const BAR = '.top';
const PAGE = ':is(main, footer)';

/** Where a key is something to write. */
const WRITING = 'form, input, textarea, select, [contenteditable]';

/** How far past the edge of the screen an arrow still finds a link, in screens. */
const REACH = 0.5;

/**
 * A link and the boxes of its first and last line. A link in a sentence can wrap, and
 * is entered at one end and left at the other.
 *
 * @typedef {{ element: HTMLElement | null, first: DOMRect, last: DOMRect }} Stop
 */

/**
 * The arrows move the real focus to the link or button beside, and scroll where there
 * is none near. Enter is the browser's own. Escape and `q` go one level out: from a post
 * to its list, from a list to the bar.
 *
 * They stay out of forms and dialogs, and out of the page while an editor is open.
 */
export class Keyboard {
  /** The item the focus is in, as the bar's path shows it, or ''. */
  selected = signal('');

  /** @param {KeyboardEvent} event */
  press(event) {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.target instanceof Element && event.target.closest(WRITING) !== null) return;
    if (document.querySelector('dialog[open], .edit-panel') !== null) return;

    if (run(event)) event.preventDefault();
  }

  /** @param {FocusEvent} event */
  focus(event) {
    const item = event.target instanceof Element ? event.target.closest('[data-item]') : null;
    this.selected.value = item === null ? '' : `/${item.getAttribute('data-item') ?? ''}`;
  }
}

/**
 * @param {KeyboardEvent} event
 * @returns {boolean} whether the key did something
 */
function run({ key, repeat }) {
  switch (key) {
    case 'ArrowDown':
      return down();
    case 'ArrowUp':
      return up();
    case 'ArrowLeft':
      return sideways(-1);
    case 'ArrowRight':
      return sideways(1);
    case 'Escape':
    case 'q':
      return !repeat && out();
    default:
      return false;
  }
}

/* ── Moving ─────────────────────────────────────────────────────────────── */

function down() {
  const from = origin();
  const bar = barHeight();
  const limit = innerHeight * (1 + REACH);

  const page = stopsIn(PAGE).filter(({ first }) => middle(first) >= bar && first.top < limit);
  const stops = isInBar(from.element) ? [...stopsIn(BAR), ...page] : page;

  const below = stops.filter((stop) => isUnder(from.last, stop.first));
  const next = below.toSorted((a, b) => a.first.top - b.first.top)[0];
  if (next === undefined) return false;
  return select(closest(from, below.filter((stop) => !isUnder(next.first, stop.first))));
}

function up() {
  const from = origin();
  const inBar = isInBar(from.element);
  const limit = barHeight() - innerHeight * REACH;

  const above = stopsIn(inBar ? BAR : PAGE).filter(
    (stop) => stop.last.bottom > limit && isUnder(stop.last, from.first),
  );
  const next = above.toSorted((a, b) => b.last.bottom - a.last.bottom)[0];
  if (next !== undefined) return select(closest(from, above.filter((stop) => !isUnder(stop.last, next.last))));

  // The bar is above the page, and not above the middle of it.
  return !inBar && scrollY < 1 && select(currentTab());
}

/** @param {-1 | 1} delta */
function sideways(delta) {
  const from = origin();
  if (from.element === null) return document.activeElement === document.body && select(currentTab());

  /** @param {Stop} stop */
  const gap = (stop) => (delta === 1 ? stop.first.left - from.last.right : from.first.left - stop.last.right);
  const line = delta === 1 ? from.last : from.first;

  const beside = stopsIn(isInBar(from.element) ? BAR : PAGE).filter((stop) => {
    const box = delta === 1 ? stop.first : stop.last;
    return stop.element !== from.element && !isUnder(line, box) && !isUnder(box, line) && gap(stop) > -1;
  });
  return select(beside.toSorted((a, b) => gap(a) - gap(b))[0]?.element);
}

/** From a post or a tag to its list, from a list to the bar, and from the bar to nothing. */
function out() {
  const path = currentPath.value;
  const parent = TABS[tabAt(path)];

  if (parent !== undefined && path !== parent.path) {
    const left = decodeURIComponent(path.slice(path.lastIndexOf('/') + 1));
    navigate(parent.path);
    void navigationSettled().then(() => {
      if (currentPath.value === parent.path) select(linkOf(left));
    });
    return true;
  }

  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body) return false;
  if (isInBar(active) || !select(currentTab())) active.blur();
  return true;
}

/**
 * @param {HTMLElement | null | undefined} element
 * @returns {boolean} whether there was one
 */
function select(element) {
  if (element === null || element === undefined) return false;
  element.focus({ preventScroll: true });
  if (!isInBar(element)) (element.closest('.item-cover') ?? element).scrollIntoView({ block: 'nearest' });
  return true;
}

/* ── Where things are ───────────────────────────────────────────────────── */

/**
 * Where a press starts: the link with the focus, or the top of what is on screen when
 * there is none or the reader scrolled away from it.
 *
 * @returns {Stop}
 */
function origin() {
  const bar = barHeight();
  const active = document.activeElement;
  const stop = active?.matches(LINKS) === true ? stopOf(active) : null;

  if (stop !== null && (isInBar(active) || (stop.last.bottom > bar && stop.first.top < innerHeight))) return stop;
  const edge = new DOMRect(0, bar, 0, 0);
  return { element: null, first: edge, last: edge };
}

/** @param {string} place @returns {Stop[]} */
function stopsIn(place) {
  return [...document.querySelectorAll(`${place} ${LINKS}`)].map(stopOf).filter((stop) => stop !== null);
}

/** @param {Element} element @returns {Stop | null} null for one that is not drawn */
function stopOf(element) {
  const lines = [...element.getClientRects()];
  const first = lines[0];
  const last = lines.at(-1);
  if (!(element instanceof HTMLElement) || first === undefined || last === undefined) return null;
  return { element, first, last };
}

/**
 * Whether one box is on a line under another. Two that are side by side overlap by
 * more than half, whatever their heights.
 *
 * @param {DOMRect} upper
 * @param {DOMRect} lower
 */
function isUnder(upper, lower) {
  return middle(lower) >= upper.bottom && middle(upper) <= lower.top;
}

/** @param {DOMRect} box */
function middle(box) {
  return (box.top + box.bottom) / 2;
}

/**
 * The stop of a row that starts nearest to where the press came from.
 *
 * @param {Stop} from
 * @param {Stop[]} row
 */
function closest(from, row) {
  /** @param {Stop} stop */
  const distance = (stop) => Math.abs(stop.first.left - from.first.left);
  return row.toSorted((a, b) => distance(a) - distance(b))[0]?.element;
}

/** @param {Element | null} element */
function isInBar(element) {
  return element !== null && element.closest(BAR) !== null;
}

function barHeight() {
  return document.querySelector(BAR)?.getBoundingClientRect().height ?? 0;
}

/** The bar's link to the section on screen, or its first one on a page outside them all. */
function currentTab() {
  const tab = document.querySelector('.tabs a[aria-current="page"]') ?? document.querySelector('.tabs a');
  return tab instanceof HTMLElement ? tab : null;
}

/** @param {string} name The `data-item` of an item. */
function linkOf(name) {
  const link = document.querySelector(`[data-item="${CSS.escape(name)}"] .item-target`);
  return link instanceof HTMLElement ? link : null;
}
