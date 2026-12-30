import {
  SignalElement,
  defineComponent,
  effect,
  signal,
  inject,
  navigate,
  t,
  untracked,
} from '@srljs/core';

import { BLOG } from '../services/blog-service.js';
import { EDIT_MODE } from '../services/edit-mode.js';
import { LANGUAGE, LANGUAGES, postPath, versionsOf } from '../services/language.js';
import { VISITS } from '../services/visits-service.js';
import { EditOutlet } from '../components/edit-outlet.js';
import { printPage } from '../entrance.js';
import { failureKey } from '../forms.js';
import { tagPath } from '../routes.js';
// Imported for the side effect, and absent from `uses` below: md-body owns its
// own children so it cannot be a srl component, whose template would wipe them
// on every render. It declares `static observedAttributes`, which is what the
// template checker reads for an element that is not one.
import '../components/md-body.js';

/** @import { PostEditor } from '../components/post-editor.js' */
/** @import { TranslationEditor } from '../components/translation-editor.js' */
/** @import { EditorView } from '../services/edit-mode.js' */
/** @import { Post, PostVersion } from '../services/types.js' */

export class PostPage extends SignalElement {
  /** @type {import('@preact/signals-core').Signal<Post | null>} */
  #post = signal(null);

  editing = signal(false);

  /** The language of a translation being started, or '' while the editor is on this version. */
  #translating = signal('');

  busy = signal(false);
  errorKey = signal('');

  /**
   * The post at this URL, or null for a slug nothing answers for. The route
   * resolves it before the page mounts. /blog/a to /blog/b re-renders this page
   * in place, and the router assigns b's post in the same turn as b's URL.
   */
  get post() {
    return this.#post.value;
  }

  set post(value) {
    this.#post.value = value;
    this.close();
  }

  get missing() {
    return this.post === null;
  }

  /**
   * Counts each post the page shows. A slug that 404s is not counted, because it
   * names no post. A draft is sent and the backend refuses it, because the only
   * reader who can open one is its author.
   */
  onMount() {
    printPage(this.lifetime);

    const stop = effect(() => {
      const slug = this.#post.value?.slug ?? '';
      untracked(() => inject(VISITS).record('post', slug));
    });
    this.lifetime.addEventListener('abort', stop);

    // The bar offers the languages of what is on screen, and an open editor is not that.
    const language = inject(LANGUAGE);
    const hide = effect(() => {
      const shown = this.editing.value ? null : this.#post.value;
      untracked(() => language.show(shown));
    });
    this.lifetime.addEventListener('abort', () => {
      hide();
      language.show(null);
    });
  }

  /* ── Languages ──────────────────────────────────────────────────────────── */

  get otherVersions() {
    const post = this.post;
    return post === null ? [] : versionsOf(post).filter(({ slug }) => slug !== post.slug);
  }

  /** @param {PostVersion} version */
  versionHref(version) {
    return postPath(version.slug);
  }

  /** @param {PostVersion} version */
  versionLabel(version) {
    const label = t(`blog.readIn.${version.language}`);
    return version.draft ? t('blog.draftVersion', { label }) : label;
  }

  /**
   * @param {MouseEvent} event
   * @param {PostVersion} version
   */
  swap(event, version) {
    void inject(LANGUAGE).swap(event, version);
  }

  /** True for a translation of a draft as well, because nobody else can open it. */
  get isDraft() {
    const post = this.post;
    return post !== null && versionsOf(post).some(({ slug, draft }) => slug === post.slug && draft);
  }

  /** Whether this is a translation, and not the post as it was written. */
  get #isTranslation() {
    const post = this.post;
    return post !== null && versionsOf(post)[0]?.slug !== post.slug;
  }

  get missingLanguages() {
    const post = this.post;
    if (post === null) return [];
    const taken = versionsOf(post).map(({ language }) => language);
    return LANGUAGES.filter((language) => !taken.includes(language));
  }

  /* ── Editing ────────────────────────────────────────────────────────────── */

  get canEdit() {
    return inject(EDIT_MODE).isOn;
  }

  get errorMessage() {
    return this.errorKey.value === '' ? '' : t(this.errorKey.value);
  }

  /** @returns {EditorView} */
  get editorView() {
    const post = this.post;
    const started = this.#translating.value;
    if (started !== '') return { editor: 'TranslationEditor', record: null, source: post, language: started };
    if (this.#isTranslation) return { editor: 'TranslationEditor', record: post, language: post?.language ?? '' };
    return { editor: 'PostEditor', record: post };
  }

  /** What deleting takes with it, where that is not only what is on screen. */
  get deleteQuestion() {
    if (this.#isTranslation) return t(`blog.deleteVersion.${this.post?.language ?? ''}`);
    return this.otherVersions.length > 0 ? t('blog.deleteAllVersions') : '';
  }

  open() {
    this.errorKey.value = '';
    this.editing.value = true;
  }

  /** @param {string} language */
  addVersion(language) {
    this.#translating.value = language;
    this.open();
  }

  close() {
    this.editing.value = false;
    this.#translating.value = '';
  }

  /**
   * The slug may have changed under the editor, in which case this URL no longer
   * names the post and the browser has to be told.
   *
   * @param {Event} event
   */
  saved(event) {
    const detail = event instanceof CustomEvent ? event.detail : null;
    const post = /** @type {Post | null} */ (detail);
    this.close();
    if (post === null) return;

    // The author goes on with the version just written, whatever the browser prefers.
    if (versionsOf(post).length > 1) inject(LANGUAGE).choose(post.language);

    // The service cached the saved record under its new slug, so the navigation
    // resolves it from the cache rather than with a request.
    const moved = post.slug !== this.post?.slug;
    this.post = post;
    if (moved) navigate(postPath(post.slug));
  }

  /** @param {string} name */
  tagHref(name) {
    return tagPath(name);
  }

  discard() {
    const post = this.post;
    if (post === null) return;
    this.busy.value = true;
    this.errorKey.value = '';
    const blog = inject(BLOG);
    const original = versionsOf(post)[0]?.slug ?? '';
    const removed = this.#isTranslation
      ? blog.removeTranslation(post.id, post.language).then(() => postPath(original))
      : blog.remove(post.id).then(() => '/blog');
    void removed
      .then((path) => navigate(path))
      .catch((cause) => {
        this.errorKey.value = failureKey(cause);
      })
      .finally(() => {
        this.busy.value = false;
      });
  }

  /** The route's `canDeactivate` asks this before it lets the editor go. */
  mayLeave() {
    const editor = /** @type {PostEditor | TranslationEditor | null} */ (
      this.querySelector('post-editor, translation-editor')
    );
    if (editor === null || !editor.isDirty) return true;
    return confirm(t('editor.unsaved'));
  }
}

await defineComponent({
  tag: 'post-page',
  element: PostPage,
  module: import.meta.url,
  uses: [EditOutlet],
});
