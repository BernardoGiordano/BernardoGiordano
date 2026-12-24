/**
 * A page prints itself when it arrives, in site.css, and this module says how much of
 * that the reader has already seen.
 *
 * A prerendered document prints before any script runs. The root, the shell and the
 * page then take it over in turn. Each one moves or replaces the elements below it, and
 * a moved element starts its animation again. `--played` starts it where the document
 * had got to.
 *
 * The property sits on `<html>`, which a prerendered document does not carry.
 */

import { schedule } from '@srljs/core';

/** Longer than any page takes to print, in milliseconds. */
const LENGTH = 2600;

/** As good as printed. */
const WHOLE = LENGTH * 10;

/**
 * When the document on screen began to print, on its timeline, or null when it holds
 * no page yet.
 *
 * @type {number | null}
 */
let began = null;

/** Note when a prerendered document began to print. Runs before the page takes over. */
export function noteFirstPrint() {
  began = null;
  if (document.querySelector('.print') === null) return;

  const prints = (document.getAnimations?.() ?? []).filter(
    (animation) => animation instanceof CSSAnimation && animation.animationName === 'print',
  );
  // The browser no longer lists a line that has finished, so an empty list is a
  // document that is done. A line it has yet to paint has no start.
  const starts = prints.map(({ startTime }) => (typeof startTime === 'number' ? startTime : Infinity));
  began = starts.length === 0 ? -Infinity : Math.min(...starts);
}

/**
 * The root or the shell has taken the document over. Call it from `onMount`, in the same
 * task as the move.
 */
export function keepPrinting() {
  if (began !== null) play(elapsed());
}

/**
 * A page is on screen for the first time. Call it from `onMount`, before anything
 * paints. What the page adds once it has printed is whole at once, such as a row that
 * comes back from its editor.
 *
 * @param {AbortSignal} lifetime
 */
export function printPage(lifetime) {
  play(elapsed());
  began = null;

  const cancel = schedule(() => play(WHOLE), LENGTH);
  lifetime.addEventListener('abort', cancel, { once: true });
}

/** How long the document has been printing, in milliseconds. */
function elapsed() {
  const now = document.timeline?.currentTime;
  return began === null || typeof now !== 'number' ? 0 : now - began;
}

/** @param {number} ms */
function play(ms) {
  const played = Math.round(Math.min(Math.max(ms, 0), WHOLE));
  document.documentElement.style.setProperty('--played', `${String(played)}ms`);
}
