/**
 * Markdown, rendered.
 *
 * THE ONE innerHTML WRITE IN THIS APPLICATION, AND WHY IT IS HERE.
 *
 * srl's template dialect sanitises every sink it can reach, but it cannot reach
 * this one: a property binding lowercases and camelCases its target, so
 * `[.inner-html]` assigns `innerHtml` and `[.innerHTML]` assigns `innerhtml` —
 * neither is a DOM property. So the write lives in application code, where it is
 * one reviewable line, and goes through srl's own HTML sink. That sink runs the
 * sanitizer every template binding uses, and its Trusted Types policy is one the
 * build's CSP already allows, so a prerender under that CSP renders the post.
 *
 * `marked` is imported lazily: it is a parser only the blog tab needs, and the
 * projects, art and CV tabs should not pay for it.
 */

import { propertySinkFor, t } from '@srljs/core';

import { collectedFootnotes, footnotes } from './md-footnotes.js';
import { openImageViewer } from './image-viewer.js';

/** @typedef {{ render: (markdown: string) => string }} Renderer */

/** @type {Promise<Renderer> | null} */
let renderer = null;

/**
 * The renderer once it has loaded, so a later render needs no await.
 * @type {Renderer | null}
 */
let loaded = null;

/** srl's sanitizer, returning markup its Trusted Types policy issued. */
const sanitize = /** @type {(markup: string) => unknown} */ (propertySinkFor('template', 'innerHTML', 'md-body'));

/**
 * How big an image is drawn, asked for by the author as a fragment on the image
 * URL: `![alt](/media/x.webp#small "caption")`. A fragment rather than raw HTML
 * in the post, because the tag allow-list below would strip attributes off it
 * anyway, and rather than a query parameter, because the media pipeline emits
 * fixed widths and this is a layout decision made per post.
 */
const SIZES = new Map([
  ['small', 'md-img-small'],
  ['medium', 'md-img-medium'],
  ['wide', 'md-img-wide'],
]);

/**
 * The endnotes, as the markup a post cannot write for itself: a rule and an
 * ordered list at the foot of the piece. Every note is inline content —
 * `parseInline` rather than `parse`, so a one-sentence note is a list item and
 * not a list item with a paragraph inside it.
 *
 * The ids and the two anchors that make a footnote a footnote are added after
 * the sanitizer has run, in `#decorateFootnotes`.
 *
 * @param {(markdown: string) => string} parseInline
 * @returns {string}
 */
function endnotes(parseInline) {
  const notes = collectedFootnotes();
  if (notes.length === 0) return '';
  const items = notes.map((note) => `<li>${parseInline(note.markdown)}</li>`).join('');
  return `<div class="md-footnotes"><hr /><ol>${items}</ol></div>`;
}

/**
 * Load the parser. The post route awaits this in its `load`, so the page mounts
 * with the parser in hand and the body renders inside the navigation, which is
 * what a prerender waits for.
 *
 * @returns {Promise<Renderer>}
 */
export function loadMarkdown() {
  renderer ??= import('marked').then(({ marked }) => {
    marked.setOptions({ gfm: true, breaks: false });
    marked.use(footnotes);

    loaded = {
      render: (markdown) => {
        // The body first, then the notes it turned out to refer to: the order is
        // the requirement, not a preference. `collectedFootnotes` reads state
        // this parse filled in, and the next call into `marked` clears it.
        const body = /** @type {string} */ (marked.parse(markdown));
        return body + endnotes((note) => /** @type {string} */ (marked.parseInline(note)));
      },
    };
    return loaded;
  });
  return renderer;
}

export class MdBody extends HTMLElement {
  static observedAttributes = ['markdown'];

  #markdown = '';

  /** Bump per assignment so a slow render cannot overwrite a newer one. */
  #generation = 0;

  constructor() {
    super();
    // One delegated listener rather than one per image: every render replaces
    // the children, and a listener per image is a listener per render to attach.
    this.addEventListener('click', (event) => this.#openImage(event));
    this.addEventListener('keydown', (event) => {
      if ((event.key === 'Enter' || event.key === ' ') && this.#openImage(event)) event.preventDefault();
    });
  }

  get markdown() {
    return this.#markdown;
  }

  /** @param {string} value */
  set markdown(value) {
    const next = typeof value === 'string' ? value : '';
    if (next === this.#markdown) return;
    this.#markdown = next;
    this.#render();
  }

  /**
   * @param {string} name
   * @param {string | null} _old
   * @param {string | null} value
   */
  attributeChangedCallback(name, _old, value) {
    if (name === 'markdown') this.markdown = value ?? '';
  }

  #render() {
    const generation = ++this.#generation;

    if (this.#markdown === '') {
      this.replaceChildren();
      return;
    }

    if (loaded !== null) {
      this.#show(loaded.render(this.#markdown));
      return;
    }
    void loadMarkdown().then(({ render }) => {
      if (generation === this.#generation) this.#show(render(this.#markdown));
    });
  }

  /**
   * Parse into an inert template and decorate there, so every image already says
   * `loading="lazy"` when it reaches the page.
   *
   * @param {string} markup
   */
  #show(markup) {
    const template = document.createElement('template');
    template.innerHTML = /** @type {string} */ (sanitize(markup));
    const content = template.content;
    this.#decorateLinks(content);
    this.#decorateTables(content);
    this.#decorateImages(content);
    this.#decorateFootnotes(content);
    this.replaceChildren(content);
  }

  /**
   * A photograph in a post is a thumbnail of what was uploaded, so pressing one opens
   * it at the size of the window. The pointer says so first: `.md-img` is `zoom-in`.
   *
   * @param {Event} event
   * @returns {boolean} whether the event was on an image
   */
  #openImage(event) {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || !image.classList.contains('md-img')) return false;
    openImageViewer({
      source: image.currentSrc === '' ? image.src : image.currentSrc,
      alt: image.alt,
      caption: image.closest('figure')?.querySelector('figcaption')?.textContent ?? '',
    });
    return true;
  }

  /**
   * A link off the site opens in a new tab, and the page it opens gets no
   * handle back to this one.
   *
   * @param {DocumentFragment} root
   */
  #decorateLinks(root) {
    for (const link of root.querySelectorAll('a[href^="http"]')) {
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
    }
  }

  /**
   * A table wider than the page scrolls in a box of its own.
   *
   * @param {DocumentFragment} root
   */
  #decorateTables(root) {
    for (const table of root.querySelectorAll('table')) {
      const box = document.createElement('div');
      box.className = 'md-table';
      table.replaceWith(box);
      box.append(table);
    }
  }

  /**
   * What makes a superscript a footnote: an id to come back to, a link to the
   * note, an id on the note and a link back. All four are attributes, and they
   * are set here rather than written into the markup `md-footnotes` emits,
   * because an `id` a post could write for itself is a DOM-clobbering surface.
   * The sanitizer prefixes every such id with `user-content-`, so these are the
   * only bare ids in a post.
   *
   * The number is read off the marker rather than counted here: a note referred
   * to twice carries the same number in both places, so the second marker is not
   * the second note.
   *
   * @param {DocumentFragment} root
   */
  #decorateFootnotes(root) {
    const seen = new Set();

    for (const marker of root.querySelectorAll('sup.md-fn-ref')) {
      const number = marker.textContent ?? '';
      const link = document.createElement('a');
      link.setAttribute('href', `#md-fn-${number}`);
      link.setAttribute('role', 'doc-noteref');
      link.textContent = number;
      marker.replaceChildren(link);
      // Only the first reference can own the id the note links back to.
      if (seen.has(number)) continue;
      seen.add(number);
      marker.id = `md-fnref-${number}`;
    }

    const list = root.querySelector('.md-footnotes > ol');
    if (list === null) return;
    root.querySelector('.md-footnotes')?.setAttribute('role', 'doc-endnotes');

    [...list.children].forEach((note, index) => {
      const number = String(index + 1);
      note.id = `md-fn-${number}`;

      const back = document.createElement('a');
      back.className = 'md-fn-back';
      back.setAttribute('href', `#md-fnref-${number}`);
      back.setAttribute('role', 'doc-backlink');
      back.setAttribute('aria-label', t('blog.footnoteBack', { number }));
      back.textContent = '\u21a9';
      // A non-breaking space, so the arrow never begins a line of its own.
      note.append(document.createTextNode('\u00a0'), back);
    });
  }

  /**
   * The size fragment becomes a class, and an image that is the whole of its
   * paragraph becomes a `figure` with its markdown title as the caption — which
   * is where a caption belongs, and where the previous rendering left it as a
   * tooltip nobody on a phone can see. Several images in one paragraph are a
   * group the author wrote as a group, so they are laid out as one.
   *
   * Nodes are moved, never re-parsed: this runs on output the sanitizer has
   * already passed, and re-serialising it would be a second `innerHTML` write.
   *
   * @param {DocumentFragment} root
   */
  #decorateImages(root) {
    for (const image of root.querySelectorAll('img')) {
      const source = image.getAttribute('src') ?? '';
      const hash = source.indexOf('#');
      if (hash !== -1) {
        image.setAttribute('src', source.slice(0, hash));
        const size = SIZES.get(source.slice(hash + 1).toLowerCase());
        if (size !== undefined) image.classList.add(size);
      }
      image.classList.add('md-img');
      image.tabIndex = 0;
      image.setAttribute('role', 'button');
      if (image.alt === '') image.alt = t('blog.imageViewer');
      image.setAttribute('loading', 'lazy');
      image.setAttribute('decoding', 'async');
    }

    for (const paragraph of root.querySelectorAll('p')) {
      const images = [...paragraph.children].filter((child) => child instanceof HTMLImageElement);
      const onlyImages =
        images.length === paragraph.childElementCount &&
        images.length > 0 &&
        (paragraph.textContent ?? '').trim() === '';
      if (!onlyImages) continue;

      const figures = images.map((image) => this.#toFigure(image));
      if (figures.length === 1) {
        paragraph.replaceWith(/** @type {HTMLElement} */ (figures[0]));
        continue;
      }

      const gallery = document.createElement('div');
      gallery.className = 'md-gallery';
      gallery.append(...figures);
      paragraph.replaceWith(gallery);
    }
  }

  /**
   * One image as a figure: a rectangular box of the page's own proportions, the
   * photograph inside it whole rather than cropped to fit, and the same image
   * blurred and darkened behind it filling whatever the shape leaves over. A
   * square photograph in a wide box is the case this exists for.
   *
   * The size class moves from the image to the box, because it is the box's
   * height it decides now.
   *
   * @param {HTMLImageElement} image
   * @returns {HTMLElement}
   */
  #toFigure(image) {
    const caption = image.getAttribute('title') ?? '';
    image.removeAttribute('title');

    const frame = document.createElement('div');
    frame.className = 'md-frame';
    for (const size of SIZES.values()) {
      if (!image.classList.contains(size)) continue;
      image.classList.remove(size);
      frame.classList.add(size);
    }

    const backdrop = document.createElement('div');
    backdrop.className = 'md-frame-fill';
    backdrop.setAttribute('aria-hidden', 'true');
    // A quote is the one character that could leave the url() it is written
    // into; the address itself has already been through the sanitizer.
    backdrop.style.backgroundImage = `url("${(image.getAttribute('src') ?? '').replaceAll('"', '%22')}")`;

    frame.append(backdrop, image);

    const figure = document.createElement('figure');
    figure.append(frame);
    if (caption !== '') {
      const legend = document.createElement('figcaption');
      legend.textContent = caption;
      figure.append(legend);
    }
    return figure;
  }
}

customElements.define('md-body', MdBody);
