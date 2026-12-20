import { token, computed, signal } from '@srljs/core';

/** @import { Signal } from '@preact/signals-core' */
/** @import { AuthSession } from '@srljs/core' */

/** @typedef {typeof import('../components/editors.js')} Editors */

/**
 * One editor by its class name, beside the properties to set on it.
 *
 * @typedef {{
 *   [Name in keyof Editors]: { readonly editor: Name } & Partial<InstanceType<Editors[Name]>>
 * }[keyof Editors]} EditorView
 */

/** @type {import('@core/foundation/types.js').InjectionToken<EditMode>} */
export const EDIT_MODE = token('EditMode');

/**
 * Whether edit affordances are on screen, and the editors they open.
 *
 * `canEdit` is the session's answer and nothing here can change it. `isOn` is a
 * toggle the signed-in owner flips. Neither is access control, because api/
 * authorizes every write again.
 *
 * The editors load the first time the owner turns the toggle on, so a reader
 * never downloads them. `isOn` waits for them, so a page that sees it true can
 * show any editor in the same render.
 */
export class EditMode {
  #wanted = signal(false);

  /** @type {Signal<Editors | null>} */
  #editors = signal(null);

  #load;

  /** True once the editors failed to load, until the next toggle. */
  failed = signal(false);

  /**
   * @param {AuthSession} session
   * @param {() => Promise<Editors>} [load]
   */
  constructor(session, load = () => import('../components/editors.js')) {
    this.#load = load;
    this.canEdit = computed(() => session.isAuthenticated.value);
    this.isOn = computed(() => this.canEdit.value && this.#wanted.value && this.#editors.value !== null);
    this.isLoading = computed(() => this.canEdit.value && this.#wanted.value && this.#editors.value === null);
  }

  async toggle() {
    this.failed.value = false;
    this.#wanted.value = !this.#wanted.value;
    if (!this.#wanted.value || this.#editors.value !== null) return;

    try {
      this.#editors.value = await this.#load();
    } catch (cause) {
      // Signing out while the editors load leaves nobody to tell.
      this.failed.value = this.#wanted.value;
      this.#wanted.value = false;
      console.error(cause);
    }
  }

  off() {
    this.#wanted.value = false;
  }

  /**
   * A new editor, for `<edit-outlet>`.
   *
   * @param {keyof Editors} name
   * @returns {HTMLElement}
   */
  create(name) {
    const editors = this.#editors.peek();
    if (editors === null) throw new Error(`${name} was asked for before edit mode was on.`);
    return new editors[name]();
  }
}
