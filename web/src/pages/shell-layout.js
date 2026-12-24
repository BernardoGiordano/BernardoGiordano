import {
  SignalElement,
  defineComponent,
  effect,
  schedule,
  signal,
  inject,
  RouteOutlet,
  currentPath,
  navigate,
  navigationError,
  AUTH_SESSION,
  t,
} from '@srljs/core';
import { UiDialog } from '@components/overlays/ui-dialog.js';

import { SiteLinks } from '../components/site-links.js';
import { keepPrinting } from '../entrance.js';
import { EDIT_MODE } from '../services/edit-mode.js';
import { KEYBOARD, switchTheme } from '../services/keyboard.js';
import { VISITS } from '../services/visits-service.js';
import { TABS, tabAt } from '../tabs.js';

/** @import { SiteSignals } from '../services/content-service.js' */

/**
 * How long the section counter waits before it is sent.
 *
 * POST /api/visits is a transactional write of up to five statements, against
 * the same eight-connection pool as the reads this page cannot paint without,
 * and nothing on the page reads its answer. Sent from the mount effect it
 * competed with /api/site and /api/projects for a connection inside the
 * first-paint window; a second later it competes with nothing. The service is
 * fire and forget by design, so the delay is not observable — and a reader who
 * leaves a section inside that second was not a page view worth the contention.
 */
const COUNT_DELAY_MS = 1000;

/**
 * The frame: a pinned bar, the page and a footer. It is a layout route, so the bar
 * and its sliding block survive every tab change, and only /login renders without it.
 */
export class ShellLayout extends SignalElement {
  /**
   * The site's data, as the route resolves it before the shell mounts. The
   * signals are the content service's own, so an edit on the page shows here.
   *
   * @type {SiteSignals}
   */
  site = {
    profile: signal(null),
    links: signal([]),
    totals: signal(null),
  };

  onMount() {
    keepPrinting();

    const keyboard = inject(KEYBOARD);
    const listen = { signal: this.lifetime };
    document.addEventListener('keydown', (event) => keyboard.press(event), listen);
    document.addEventListener('focusin', (event) => keyboard.focus(event), listen);
    document.addEventListener('focusout', () => (keyboard.selected.value = ''), listen);

    // The shell outlives every tab change, so the section counter belongs here
    // and not on four pages. An effect because `activeTab` reads the router's
    // path signal: the layout is not remounted when the tab changes, and a hook
    // would count the tab the site was opened on and nothing after it. The
    // service sends each section once per page session, so this fires again only
    // for a section not yet visited.
    //
    // The tab is read in the effect body and the request is not: the read is
    // what subscribes to the path signal, and the write has no business in the
    // first paint. The timer's cancel is the effect's cleanup, so a section left
    // inside COUNT_DELAY_MS is not counted and the one settled on is.
    const stop = effect(() => {
      const tab = this.activeTab;
      // A page that goes takes the focus with it, and no event says so.
      keyboard.selected.value = '';
      return schedule(() => inject(VISITS).record('tab', tab), COUNT_DELAY_MS);
    });
    this.lifetime.addEventListener('abort', stop);
  }

  /* ── The bar ────────────────────────────────────────────────────────────── */

  get tabs() {
    return TABS;
  }

  /** The tab whose section the current URL is inside, blog posts included. */
  get activeTab() {
    return TABS[tabAt(currentPath.value)]?.key ?? '';
  }

  /**
   * Where the block under the active tab is, in cells. A tab is its word and a cell
   * on each side, and the tabs are a cell apart. Null on a page outside every tab.
   */
  get block() {
    const at = tabAt(currentPath.value);
    if (at === -1) return null;
    const widths = TABS.map((tab) => t(`nav.${tab.key}`).length + 2);
    const left = widths.slice(0, at).reduce((sum, width) => sum + width + 1, 0);
    return { left, width: widths[at] ?? 0 };
  }

  /** The address as a shell would print it, and what the keyboard has selected in it. */
  get path() {
    return `~${decodeURIComponent(currentPath.value)}${inject(KEYBOARD).selected.value}`;
  }

  get profile() {
    return this.site.profile;
  }

  switchTheme() {
    switchTheme();
  }

  /**
   * `#page` would change the URL, and the router would read it as a navigation.
   *
   * @param {Event} event
   */
  skip(event) {
    event.preventDefault();
    this.querySelector('main')?.focus();
  }

  /** @param {string} word */
  lower(word) {
    return word.toLowerCase();
  }

  /* ── The list of keys ───────────────────────────────────────────────────── */

  get keysOpen() {
    return inject(KEYBOARD).helpOpen;
  }

  get lettersOn() {
    return inject(KEYBOARD).letters;
  }

  get keys() {
    const rows = [
      { caps: ['1', '2', '3', '4'], does: t('keys.tabs') },
      { caps: ['h', 'l'], does: t('keys.sideways') },
      { caps: ['j', 'k'], does: t('keys.items') },
      { caps: ['\u2193', '\u2191'], does: t('keys.arrows') },
      { caps: ['enter', 'o'], does: t('keys.enter') },
      { caps: ['esc', 'u'], does: t('keys.back') },
      { caps: ['t'], does: t('keys.theme') },
      { caps: ['?'], does: t('keys.help') },
    ];
    if (this.canEdit.value) {
      rows.splice(-1, 0, { caps: ['e'], does: t('keys.edit') }, { caps: ['ctrl', 'enter'], does: t('keys.save') });
    }
    return rows;
  }

  openKeys() {
    this.keysOpen.value = true;
  }

  closeKeys() {
    this.keysOpen.value = false;
  }

  /** @param {boolean} on */
  setLetters(on) {
    inject(KEYBOARD).setLetters(on);
  }

  /* ── Editing ────────────────────────────────────────────────────────────── */

  /**
   * True while the latest navigation failed. The router left the previous screen
   * and its URL in place, so this says why the click did nothing.
   */
  get navigationFailed() {
    return navigationError.value !== null;
  }

  get canEdit() {
    return inject(EDIT_MODE).canEdit;
  }

  get isEditing() {
    return inject(EDIT_MODE).isOn;
  }

  /** True from the first press of the edit switch until the editors are here. */
  get isEditLoading() {
    return inject(EDIT_MODE).isLoading;
  }

  get editFailed() {
    return inject(EDIT_MODE).failed;
  }

  toggleEditing() {
    void inject(EDIT_MODE).toggle();
  }

  signOut() {
    inject(EDIT_MODE).off();
    // Local state is gone either way. A failed revocation still rejects, so
    // the page's error reporting names it.
    void inject(AUTH_SESSION)
      .logout()
      .finally(() => navigate('/projects'));
  }
}

await defineComponent({
  tag: 'shell-layout',
  element: ShellLayout,
  module: import.meta.url,
  uses: [RouteOutlet, SiteLinks, UiDialog],
});
