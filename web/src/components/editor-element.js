import { SignalElement, group, settled, signal, t } from '@srljs/core';
import { focusInvalidField } from '@components/inputs/ui-field.js';

import { takeFocus } from '../focus.js';
import { failureKey } from '../forms.js';

/** @import { FormGroup } from '@srljs/core' */

/**
 * What the five editors on this site do identically: refuse a submit that has an
 * invalid field and put the caret in it, switch the form off while the request is
 * in flight, turn a failure into one sentence, and answer the page with `saved`
 * or `cancelled`. Both events bubble, because a page listens on the `<edit-outlet>`
 * around the editor.
 *
 * For a keyboard, an editor takes the focus when it opens and hands it back when it
 * closes. Escape cancels it, and Ctrl or Cmd with Enter saves it.
 *
 * A base class rather than a component: it has no template and no tag, and every
 * editor's markup is its own.
 */
export class EditorElement extends SignalElement {
  busy = signal(false);
  errorKey = signal('');

  /** @type {FormGroup<any>} Every editor builds its own from the record. */
  form = group({});

  /** @type {Element | null} What holds this editor, and the row or button it replaced. */
  #home = null;

  onMount() {
    this.#home = this.closest('edit-outlet, link-form')?.parentElement ?? null;
    this.addEventListener('keydown', (event) => this.#key(event), { signal: this.lifetime });
    void settled(this).then(() => {
      if (this.isConnected) this.#firstField?.focus();
    });
  }

  onDestroy() {
    const home = this.#home;
    const isNew = !('record' in this) || this.record === null;
    // After the page has drawn what the editor stood in for.
    void Promise.resolve()
      .then(() => (home === null ? undefined : settled(home)))
      .then(() => takeFocus(home?.querySelector(isNew ? '[data-opener]' : '[data-does="edit"]')));
  }

  get #firstField() {
    const field = this.querySelector('.edit-input, .edit-area');
    return field instanceof HTMLElement ? field : null;
  }

  /** @param {KeyboardEvent} event */
  #key(event) {
    // A dialog inside the editor answers its own keys.
    if (event.defaultPrevented || event.isComposing) return;
    if (event.target instanceof Element && event.target.closest('dialog') !== null) return;

    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (!this.busy.value) this.save();
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      this.#escape();
    }
  }

  /** What was typed is not thrown away on one key: the first press only reaches Cancel. */
  #escape() {
    const cancel = this.querySelector('[data-cancel]');
    if (this.form.dirty.value && cancel instanceof HTMLElement && document.activeElement !== cancel) {
      cancel.focus();
      return;
    }
    if (!this.busy.value) this.cancel();
  }

  get errorMessage() {
    return this.errorKey.value === '' ? '' : t(this.errorKey.value);
  }

  cancel() {
    this.dispatchEvent(new CustomEvent('cancelled', { bubbles: true }));
  }

  /**
   * The dialect has no statement sequence, so `preventDefault` cannot live in the
   * template beside the call.
   *
   * @param {Event} event
   */
  submit(event) {
    event.preventDefault();
    this.save();
  }

  /** Every editor overrides this; the form's markup is what differs, not the flow. */
  save() {}

  /**
   * @param {FormGroup<any>} form
   * @param {() => Promise<unknown>} write
   */
  commit(form, write) {
    if (!form.markSubmitted()) {
      focusInvalidField(this, form);
      return;
    }

    this.busy.value = true;
    this.errorKey.value = '';
    form.setDisabled(true);

    void write()
      .then((saved) => {
        // The baseline moves to what was just sent, so the form is no longer
        // dirty: a navigation guard asked right after a save must not claim
        // there is unsaved work.
        form.reset(form.values);
        // The record travels with the event: a page that has to navigate to what
        // was just created cannot read the new slug from anywhere else.
        this.dispatchEvent(new CustomEvent('saved', { detail: saved, bubbles: true }));
      })
      .catch((cause) => {
        this.errorKey.value = failureKey(cause);
      })
      .finally(() => {
        this.busy.value = false;
        form.setDisabled(false);
      });
  }
}
