import { defineComponent, inject, field, group, maxLength, pattern, required, t } from '@srljs/core';
import { UiField } from '@components/inputs/ui-field.js';

import { EditorElement } from './editor-element.js';
import { MdEditor } from './md-editor.js';
import { SLUG } from './post-editor.js';
import { BLOG } from '../services/blog-service.js';
import { slugify } from '../forms.js';

/** @import { Post } from '../services/types.js' */

/**
 * A post in another language than the one it was written in: the fields a translation
 * changes and no others.
 *
 * A new one opens with the text of the version on screen, to be written over, so the
 * images, the links and the footnotes are already in place. It starts as a draft for the
 * same reason, because until then it is the other language under this one's name.
 */
export class TranslationEditor extends EditorElement {
  static properties = {
    record: { attribute: false },
    source: { attribute: false },
    language: { type: String },
  };

  /** @type {Post | null} The translation, or null for one not written yet. */
  record = null;

  /** @type {Post | null} The version a new translation starts from. */
  source = null;

  language = '';

  /** @type {Post | null} */
  #built = null;

  /** Whether the slug has been typed in. Until it has, it follows the title. */
  #slugOwned = false;

  form = buildForm(null, null);

  /** @param {Map<PropertyKey, unknown>} changed */
  willUpdate(changed) {
    super.willUpdate(changed);
    const from = this.record ?? this.source;
    if (from !== this.#built) {
      this.#built = from;
      this.#slugOwned = this.record !== null;
      this.form = buildForm(this.record, this.source);
    }
  }

  get languageName() {
    return this.language === '' ? '' : t(`blog.languageName.${this.language}`);
  }

  /** What the page's navigation guard asks before it leaves. */
  get isDirty() {
    return this.form.dirty.value;
  }

  /** @param {Event} event */
  titleTyped(event) {
    if (this.#slugOwned) return;
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    this.form.fields.slug.setValue(slugify(input.value));
  }

  slugTyped() {
    this.#slugOwned = true;
  }

  save() {
    const id = (this.record ?? this.source)?.id;
    if (id === undefined) return;
    const { slug, title, summary, body, draft } = this.form.values;
    const translation = { slug: slug.trim(), title: title.trim(), summary, body, draft };

    const blog = inject(BLOG);
    const isNew = this.record === null;
    this.commit(this.form, () =>
      isNew
        ? blog.createTranslation(id, this.language, translation)
        : blog.saveTranslation(id, this.language, translation),
    );
  }
}

/**
 * @param {Post | null} record
 * @param {Post | null} source
 */
function buildForm(record, source) {
  const from = record ?? source;
  return group({
    title: field(from?.title ?? '', [required(), maxLength(255)]),
    slug: field(record?.slug ?? '', [required(), pattern(SLUG), maxLength(200)]),
    summary: field(from?.summary ?? ''),
    draft: field(record?.draft ?? true),
    body: field(from?.body ?? ''),
  });
}

await defineComponent({
  tag: 'translation-editor',
  element: TranslationEditor,
  module: import.meta.url,
  uses: [UiField, MdEditor],
});
