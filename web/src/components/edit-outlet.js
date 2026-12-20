import { assignProps, defineComponent, inject } from '@srljs/core';

import { EDIT_MODE } from '../services/edit-mode.js';

/** @import { EditorView } from '../services/edit-mode.js' */

/**
 * The place an editor goes.
 *
 *     <edit-outlet
 *       *if="isEditing(project)"
 *       [.view]="{ editor: 'ProjectEditor', record: project }"
 *       (saved)="close()"
 *     ></edit-outlet>
 *
 * The page names the editor and its properties, and edit mode supplies the
 * element. The editor's events bubble, so the page listens here.
 *
 * It extends `HTMLElement` because it manages its one child directly.
 */
export class EditOutlet extends HTMLElement {
  /** @type {HTMLElement | undefined} */
  #editor;

  /** @type {EditorView['editor'] | undefined} */
  #name;

  /**
   * A template builds a new view on each render. The same editor keeps its
   * element, so a half-written form survives.
   *
   * @param {EditorView} view
   */
  set view({ editor: name, ...props }) {
    const editor = this.#name === name ? this.#editor : undefined;
    const shown = editor ?? inject(EDIT_MODE).create(name);

    // Before the insertion, so the first render already has the record.
    assignProps(shown, { where: '<edit-outlet>', props });
    if (shown === editor) return;

    this.#name = name;
    this.#editor = shown;
    this.replaceChildren(shown);
  }
}

await defineComponent({
  tag: 'edit-outlet',
  element: EditOutlet,
  module: import.meta.url,
  template: false,
});
