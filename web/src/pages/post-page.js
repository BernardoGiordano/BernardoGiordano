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
import { VISITS } from '../services/visits-service.js';
import { EditOutlet } from '../components/edit-outlet.js';
import { NewsletterForm } from '../components/newsletter-form.js';
import { printPage } from '../entrance.js';
import { failureKey } from '../forms.js';
import { tagPath } from '../routes.js';
// Imported for the side effect, and absent from `uses` below: md-body owns its
// own children so it cannot be a srl component, whose template would wipe them
// on every render. It declares `static observedAttributes`, which is what the
// template checker reads for an element that is not one.
import '../components/md-body.js';

/** @import { PostEditor } from '../components/post-editor.js' */
/** @import { Post } from '../services/types.js' */

export class PostPage extends SignalElement {
  /** @type {import('@preact/signals-core').Signal<Post | null>} */
  #post = signal(null);

  editing = signal(false);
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
    this.editing.value = false;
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
  }

  get canEdit() {
    return inject(EDIT_MODE).isOn;
  }

  get errorMessage() {
    return this.errorKey.value === '' ? '' : t(this.errorKey.value);
  }

  open() {
    this.errorKey.value = '';
    this.editing.value = true;
  }

  close() {
    this.editing.value = false;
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
    this.editing.value = false;
    if (post === null) return;

    // The service cached the saved record under its new slug, so the navigation
    // resolves it from the cache rather than with a request.
    const moved = post.slug !== this.post?.slug;
    this.post = post;
    if (moved) navigate(`/blog/${post.slug}`);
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
    void inject(BLOG)
      .remove(post.id, post.slug)
      .then(() => navigate('/blog'))
      .catch((cause) => {
        this.errorKey.value = failureKey(cause);
      })
      .finally(() => {
        this.busy.value = false;
      });
  }

  /** The route's `canDeactivate` asks this before it lets the editor go. */
  mayLeave() {
    const editor = /** @type {PostEditor | null} */ (this.querySelector('post-editor'));
    if (editor === null || !editor.isDirty) return true;
    return confirm(t('editor.unsaved'));
  }
}

await defineComponent({
  tag: 'post-page',
  element: PostPage,
  module: import.meta.url,
  uses: [EditOutlet, NewsletterForm],
});
