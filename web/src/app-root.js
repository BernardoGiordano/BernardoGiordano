import {
  SignalElement,
  defineComponent,
  attachRouter,
  releaseChanged,
  signal,
  watchRelease,
} from '@srljs/core';

import { createRoutes } from './routes.js';

export class AppRoot extends SignalElement {
  /**
   * True once the origin serves a different build than this tab loaded. It never
   * goes back to false: the tab cannot become less stale by being asked again.
   *
   * Not `updated`, which is Lit's post-render callback: a field of that name is
   * called with the changed properties on every render and is not a function.
   */
  newBuild = releaseChanged;

  /**
   * True once the entry navigation failed. Its data is part of it, so an API
   * that does not answer leaves no page to show, and the router has stopped.
   */
  startFailed = signal(false);

  /** @type {(() => void) | undefined} */
  #stopWatching;

  onMount() {
    void attachRouter(this, createRoutes()).catch((cause) => {
      this.startFailed.value = true;
      console.error(cause);
    });

    /* A deploy lands, this tab keeps the chunk hashes it booted with, and the
       failure it eventually shows is a route that will not load. The read rides
       the navigations the visitor is already making — at a commit boundary, at
       most once a minute — so the answer arrives at the one moment they can act
       on it. */
    this.#stopWatching = watchRelease();
  }

  onDestroy() {
    this.#stopWatching?.();
  }

  reload() {
    globalThis.location.reload();
  }
}

await defineComponent({ tag: 'app-root', element: AppRoot, module: import.meta.url });
