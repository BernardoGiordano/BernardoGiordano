import {
  SignalElement,
  defineComponent,
  effect,
  signal,
  schedule,
  inject,
  RouteOutlet,
  currentPath,
  navigate,
  navigationError,
  setTheme,
  theme,
  AUTH_SESSION,
  t,
} from '@srljs/core';

import { compactNumber, socialHandle } from '../format.js';
import { EDIT_MODE } from '../services/edit-mode.js';
import { VISITS } from '../services/visits-service.js';
import { EditOutlet } from '../components/edit-outlet.js';
import { ProfileCard } from '../components/profile-card.js';

/** @import { ThemePreference } from '@core/appearance/types.js' */
/** @import { SiteSignals } from '../services/content-service.js' */

/** @type {ReadonlyArray<ThemePreference>} */
const THEME_ORDER = ['system', 'light', 'dark'];

/** @type {Readonly<Record<string, string>>} */
const THEME_ICONS = { light: 'sun', dark: 'moon', system: 'monitor' };

const TABS = [
  { key: 'projects', path: '/projects' },
  { key: 'art', path: '/art' },
  { key: 'cv', path: '/cv' },
  { key: 'blog', path: '/blog' },
];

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
 * The frame: a rail that does not move and a column that does. It is a layout
 * route, so both survive every tab change and only /login renders without them.
 */
export class ShellLayout extends SignalElement {
  copied = signal(false);

  /**
   * The rail's data, as the route resolves it before the shell mounts. The
   * signals are the content service's own, so an edit in the rail shows here.
   *
   * @type {SiteSignals}
   */
  site = {
    profile: signal(null),
    links: signal([]),
    totals: signal(null),
  };

  /**
   * Cancels the "copied" flash. Through the library's clock, which is the seam a
   * suite drives instead of sleeping, and held rather than discarded so a second
   * copy does not have the first one's timer end its confirmation early.
   *
   * @type {(() => void) | undefined}
   */
  #unflash;

  onMount() {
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
      return schedule(() => inject(VISITS).record('tab', tab), COUNT_DELAY_MS);
    });
    this.lifetime.addEventListener('abort', stop);
  }

  get tabs() {
    return TABS;
  }

  get profile() {
    return this.site.profile;
  }

  get links() {
    return this.site.links;
  }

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

  /**
   * The site's two numbers: every star and every counted download across both
   * accounts the backend sweeps, forks excluded.
   *
   * Read rather than computed. They were the project list added up, which was
   * the wrong sum twice over: the list is a curation of the handful of things
   * worth a paragraph, and the rest of the account — thirty-odd repositories
   * carrying a fifth of the stars between them — counted for nothing. The
   * backend sums `owned_repos`, and `downloadsOverride` no longer enters into
   * it: an override is one project card's correction, not a fact about an
   * account, and adding it to a total of what GitHub reported would be counting
   * one repository twice.
   *
   * A declared package does enter into it, by substitution and not addition: its
   * registry's count replaces the GitHub figure for that repository, the same
   * rule the card applies, so the line under the tabs and the chips above it
   * agree about what a download is.
   */
  get totalStars() {
    return this.site.totals.value?.stars ?? 0;
  }

  get totalDownloads() {
    return this.site.totals.value?.downloads ?? 0;
  }

  /**
   * The totals are the project list's own figure, so they belong to that tab
   * and to no other: on /art or /cv the line is a number about something the
   * page does not show.
   */
  get hasTotals() {
    return this.activeTab === 'projects' && (this.totalStars > 0 || this.totalDownloads > 0);
  }

  /**
   * The same two numbers as one line for the end of the tab bar. Joined here
   * rather than as two spans in the template because the middot between them
   * belongs to neither: a project list with no downloads would otherwise render
   * a separator with nothing after it.
   */
  get totalsLine() {
    const parts = [];
    if (this.totalStars > 0) {
      parts.push(`${compactNumber(this.totalStars)} ${t('projects.totalStars')}`);
    }
    if (this.totalDownloads > 0) {
      parts.push(`${compactNumber(this.totalDownloads)} ${t('projects.totalDownloads')}`);
    }
    return parts.join(' \u00b7 ');
  }

  /**
   * The handle for a rail link, falling back to its label. The icon beside it
   * already says which network it is, so `in/bernardogiordano` is the row's only
   * new information and `LinkedIn` was none of it. The label stays as the row's
   * `title`, and is what shows for an address that names no handle.
   *
   * @param {import('../services/types.js').SiteLink} link
   */
  handle(link) {
    return socialHandle(link.url) || link.label;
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

  get themeName() {
    return theme.value;
  }

  /** The tab whose section the current URL is inside, blog posts included. */
  get activeTab() {
    const path = currentPath.value;
    return this.tabs.find((tab) => path === tab.path || path.startsWith(`${tab.path}/`))?.key ?? '';
  }

  /** The mark under the active tab is a gradient element, so this is only the
   * label's colour.
   *
   * @param {string} key
   */
  tabClasses(key) {
    return this.activeTab === key ? 'text-brand' : 'text-ink/55 hover:text-ink';
  }

  toggleTheme() {
    const next = THEME_ORDER[(THEME_ORDER.indexOf(theme.value) + 1) % THEME_ORDER.length];
    setTheme(next ?? 'system');
  }

  get themeIcon() {
    return THEME_ICONS[this.themeName] ?? 'monitor';
  }

  toggleEditing() {
    void inject(EDIT_MODE).toggle();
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

  onDestroy() {
    this.#unflash?.();
  }

  signOut() {
    inject(EDIT_MODE).off();
    // Local state is gone either way. A failed revocation still rejects, so
    // the page's error reporting names it.
    void inject(AUTH_SESSION)
      .logout()
      .finally(() => navigate('/projects'));
  }

  get isSignedIn() {
    return inject(AUTH_SESSION).isAuthenticated;
  }
}

await defineComponent({
  tag: 'shell-layout',
  element: ShellLayout,
  module: import.meta.url,
  uses: [EditOutlet, ProfileCard, RouteOutlet],
});
