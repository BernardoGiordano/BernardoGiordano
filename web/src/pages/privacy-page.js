import { SignalElement, defineComponent } from '@srljs/core';

import { printPage } from '../entrance.js';

/**
 * What the site does with a reader's data, in English and in Italian. The text is in the
 * template and not in the message bundle, because both languages are on the page at once.
 *
 * It states facts the code and the server decide: `visits.purge` and `auth.purge_expired`,
 * nginx's log rotation, the signup limit's window, and Buttondown's tracking setting.
 * Change the text when one of them changes.
 */
export class PrivacyPage extends SignalElement {
  onMount() {
    printPage(this.lifetime);
  }
}

await defineComponent({ tag: 'privacy-page', element: PrivacyPage, module: import.meta.url });
