import { API_CLIENT, ApiError, SignalElement, defineComponent, inject, signal, t } from '@srljs/core';

import { CONTENT } from '../services/content-service.js';

/**
 * Where a reader signs up for project updates and new posts by email. It draws nothing
 * while the backend has no newsletter to sign up to.
 */
export class NewsletterForm extends SignalElement {
  busy = signal(false);
  failed = signal(false);
  messageKey = signal('');

  get isOffered() {
    return inject(CONTENT).newsletter.value;
  }

  get message() {
    return this.messageKey.value === '' ? '' : t(this.messageKey.value);
  }

  /** @param {SubmitEvent} event */
  submit(event) {
    event.preventDefault();
    const field = this.querySelector('input');
    if (field === null || this.busy.value) return;

    this.busy.value = true;
    this.messageKey.value = '';

    void inject(API_CLIENT)
      .post('/newsletter', { email: field.value.trim() })
      .then(() => {
        field.value = '';
        this.failed.value = false;
        this.messageKey.value = 'newsletter.sent';
      })
      .catch((cause) => {
        this.failed.value = true;
        this.messageKey.value = refusalKey(cause);
      })
      .finally(() => {
        this.busy.value = false;
      });
  }
}

/**
 * @param {unknown} cause
 * @returns {string}
 */
function refusalKey(cause) {
  if (cause instanceof ApiError && cause.status === 422) return 'newsletter.invalid';
  if (cause instanceof ApiError && cause.status === 429) return 'newsletter.tooMany';
  return 'newsletter.failed';
}

await defineComponent({ tag: 'newsletter-form', element: NewsletterForm, module: import.meta.url });
