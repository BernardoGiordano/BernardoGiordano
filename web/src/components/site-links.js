import { SignalElement, defineComponent, inject } from '@srljs/core';

import { networkName, socialHandle } from '../format.js';
import { CONTENT } from '../services/content-service.js';

/** @import { SiteLink } from '../services/types.js' */

/** Where else to find the site's owner: on the home page, and at the foot of every other. */
export class SiteLinks extends SignalElement {
  get links() {
    return inject(CONTENT).links;
  }

  /** @param {SiteLink} link */
  name(link) {
    return networkName(link);
  }

  /** @param {SiteLink} link */
  handle(link) {
    return socialHandle(link.url) || link.label;
  }
}

await defineComponent({ tag: 'site-links', element: SiteLinks, module: import.meta.url });
