import { SignalElement, defineComponent, signal, schedule, t } from '@srljs/core';

import { takeFocus } from '../focus.js';

/**
 * Edit, move, delete: the four controls every editable row on this site has, and
 * the two-step delete they all need.
 *
 * Nothing here is called `remove`: `Element.remove()` is a DOM method, and a
 * component that redefines it hands anything holding the element — the router
 * included — a confirmation step instead of a way to take it out of the page.
 *
 * A confirmation step rather than `window.confirm`, which blocks the page and
 * cannot be styled, and rather than a dialog, which is a lot of machinery for one
 * question about one row. The armed state times out: a row left mid-confirm is a
 * row that will be clicked by accident later.
 */
export class RowTools extends SignalElement {
  static properties = {
    canUp: { type: Boolean, attribute: 'can-up' },
    canDown: { type: Boolean, attribute: 'can-down' },
    canEdit: { type: Boolean, attribute: 'can-edit' },
    canMove: { type: Boolean, attribute: 'can-move' },
    canDelete: { type: Boolean, attribute: 'can-delete' },
    busy: { type: Boolean },
    name: { type: String },
    question: { type: String },
  };

  canUp = false;
  canDown = false;
  canEdit = true;

  /** Off where the order is not a choice: art is sorted by release date. */
  canMove = true;
  canDelete = true;
  busy = false;

  /** What the tools act on, for a reader who reaches them without the row in sight. */
  name = '';

  /** What the confirmation asks, where the usual question does not say what goes. */
  question = '';

  confirming = signal(false);

  /**
   * Cancels the arm timeout, or `undefined` when nothing is armed. Through the
   * library's clock rather than `setTimeout`, because a component that owns its
   * own timer leaves a suite one move — sleep past it — and `assert nothing
   * happened within 5 seconds` is both slow and a weaker claim than the one the
   * test means. A manual clock flushes it instead.
   *
   * @type {(() => void) | undefined}
   */
  #disarm;

  /** When the confirm step became live, so a double-click cannot clear it. */
  #armedAt = 0;

  /**
   * The control pressed last, while its write is in flight. The write switches every
   * control off and may move or remove the row, and each of those drops the focus.
   */
  #pressed = '';

  /** @type {Element | null} The row that takes the focus if this one is deleted. */
  #neighbour = null;

  onDestroy() {
    this.#disarm?.();
    if (this.#pressed !== 'remove') return;
    const next = this.#neighbour;
    void Promise.resolve().then(() => {
      if (!this.isConnected) takeFocus(next?.querySelector('[data-does]:not(:disabled)'));
    });
  }

  /** @param {Map<PropertyKey, unknown>} changed */
  updated(changed) {
    super.updated(changed);
    if (!changed.has('busy') || this.busy || this.#pressed === '') return;
    // The last row can no longer move down, so its focus goes to the control beside.
    const control = [`"${this.#pressed}"`, '"move-up"', '"move-down"', '"edit"']
      .map((does) => this.querySelector(`[data-does=${does}]:not(:disabled)`))
      .find((found) => found !== null);
    this.#pressed = '';
    takeFocus(control);
  }

  /**
   * A key held down repeats its click, which would arm the delete and then confirm it.
   * Escape takes the question back.
   *
   * @param {KeyboardEvent} event
   */
  key(event) {
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
    if (event.key === 'Escape' && this.confirming.value) {
      event.preventDefault();
      this.cancel();
    }
  }

  edit() {
    this.#dispatch('edit');
  }

  up() {
    this.#dispatch('move-up');
  }

  down() {
    this.#dispatch('move-down');
  }

  /**
   * First click arms, second deletes — except for the second click of a
   * double-click, which is ignored: the point of the step is that the question
   * gets read, and 300 ms is not long enough to have read it.
   */
  pressDelete() {
    if (!this.confirming.value) {
      this.confirming.value = true;
      this.#armedAt = Date.now();
      this.#disarm?.();
      this.#disarm = schedule(() => {
        this.confirming.value = false;
      }, 5000);
      return;
    }
    if (Date.now() - this.#armedAt < 300) return;
    this.#disarm?.();
    this.confirming.value = false;
    const row = this.closest('li, section');
    this.#neighbour = row?.nextElementSibling ?? row?.previousElementSibling ?? null;
    this.#dispatch('remove');
  }

  cancel() {
    const held = this.contains(document.activeElement);
    this.#disarm?.();
    this.confirming.value = false;

    // The cancel button goes with the question, and the focus with it.
    const remove = this.querySelector('[data-does="remove"]');
    if (held && remove instanceof HTMLElement) remove.focus();
  }

  get confirmLabel() {
    return this.question === '' ? t('site.confirmDelete') : this.question;
  }

  /**
   * Bubbling, because a page listens on the `<edit-outlet>` around the tools.
   *
   * @param {string} name
   */
  #dispatch(name) {
    if (name !== 'edit' && this.contains(document.activeElement)) this.#pressed = name;
    this.dispatchEvent(new CustomEvent(name, { bubbles: true }));
  }
}

await defineComponent({ tag: 'row-tools', element: RowTools, module: import.meta.url });
