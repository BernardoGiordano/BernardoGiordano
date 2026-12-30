/**
 * Where a reader is in a text, kept while the text is swapped for its translation.
 *
 * Lengths differ between languages, so a scroll position means nothing in the other one.
 * What the two share is their shape. The place is the section, the block within it and
 * how far through that block the reader is.
 */

const HEADING = /^H[1-6]$/u;

/**
 * Note what is at `edge`, the line under the bar, and answer with the call that scrolls
 * the text then in `body` to the same place.
 *
 * @param {Element} body
 * @param {number} edge in pixels from the top of the window
 * @returns {() => void}
 */
export function keepPlace(body, edge) {
  const top = scrollY;
  const { top: start, bottom: end } = body.getBoundingClientRect();
  if (start >= edge) return () => scrollTo({ top, behavior: 'instant' });
  if (end <= edge) return () => scrollToLine(body.getBoundingClientRect().bottom, end);

  for (const [section, blocks] of sectionsOf(body).entries()) {
    for (const [block, element] of blocks.entries()) {
      const box = element.getBoundingClientRect();
      if (box.bottom <= edge) continue;

      const through = Math.max(0, edge - box.top) / box.height;
      const line = Math.max(edge, box.top);
      return () => {
        const sections = sectionsOf(body);
        const there = sections[Math.min(section, sections.length - 1)] ?? [];
        const target = there[Math.min(block, there.length - 1)]?.getBoundingClientRect();
        if (target !== undefined) scrollToLine(target.top + through * target.height, line);
      };
    }
  }
  return () => scrollTo({ top, behavior: 'instant' });
}

/**
 * Scroll so that what is at `from` is at `to`, both in pixels from the top of the window.
 *
 * @param {number} from
 * @param {number} to
 */
function scrollToLine(from, to) {
  scrollBy({ top: from - to, behavior: 'instant' });
}

/**
 * The blocks of a text, in one list per heading and one for what is before the first.
 *
 * @param {Element} body
 * @returns {Element[][]}
 */
function sectionsOf(body) {
  /** @type {Element[][]} */
  const sections = [[]];
  for (const element of body.children) {
    if (HEADING.test(element.tagName)) sections.push([]);
    sections.at(-1)?.push(element);
  }
  return sections;
}
