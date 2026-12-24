import { SignalElement, defineComponent, schedule, signal, inject } from '@srljs/core';

import { CONTENT } from '../services/content-service.js';
import { EDIT_MODE } from '../services/edit-mode.js';
import { EditOutlet } from './edit-outlet.js';
import { PixelPortrait } from './pixel-portrait.js';
import { SiteLinks } from './site-links.js';

/** Who the site is about: the name, the facts beside it and the portrait. */
export class SiteHero extends SignalElement {
  editing = signal(false);
  copied = signal(false);

  /**
   * Cancels the "copied" flash. Held, so a second copy does not have the first one's
   * timer end its confirmation early.
   *
   * @type {(() => void) | undefined}
   */
  #unflash;

  onDestroy() {
    this.#unflash?.();
  }

  get profile() {
    return inject(CONTENT).profile;
  }

  get canEdit() {
    return inject(EDIT_MODE).isOn;
  }

  /** The name, a word to a line. */
  get words() {
    return (this.profile.value?.name ?? '').split(/\s+/u).filter((word) => word !== '');
  }

  open() {
    this.editing.value = true;
  }

  close() {
    this.editing.value = false;
  }

  copyEmail() {
    const email = this.profile.value?.email ?? '';
    if (email === '') return;
    void navigator.clipboard.writeText(email).then(() => {
      this.copied.value = true;
      this.#unflash?.();
      this.#unflash = schedule(() => {
        this.copied.value = false;
      }, 1600);
    });
  }
}

await defineComponent({
  tag: 'site-hero',
  element: SiteHero,
  module: import.meta.url,
  uses: [EditOutlet, PixelPortrait, SiteLinks],
});
