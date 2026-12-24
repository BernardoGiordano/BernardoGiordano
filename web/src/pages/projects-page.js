import { SignalElement, defineComponent, signal, inject, t } from '@srljs/core';

import { CONTENT } from '../services/content-service.js';
import { PROJECTS } from '../services/projects-service.js';
import { EDIT_MODE } from '../services/edit-mode.js';
import { EditOutlet } from '../components/edit-outlet.js';
import { SiteHero } from '../components/site-hero.js';
import { printPage } from '../entrance.js';
import { compactNumber, relativeTime, wholeNumber } from '../format.js';
import { failureKey, moved } from '../forms.js';

/** @import { ReadonlySignal } from '@preact/signals-core' */
/** @import { Project } from '../services/types.js' */

/** No row has this id, so it is the one that means "the row being added". */
const NEW_ROW = 0;

export class ProjectsPage extends SignalElement {
  /** The row whose editor is open: an id, `NEW_ROW`, or -1 for none. */
  editing = signal(-1);

  /** The row a delete, reorder or refresh is in flight for. */
  busyId = signal(-1);

  errorKey = signal('');

  /**
   * The rows, as the route resolves them before the page mounts. The signal is
   * the projects service's own, so the editor's writes show here.
   *
   * @type {ReadonlySignal<readonly Project[]>}
   */
  rows = signal([]);

  onMount() {
    printPage(this.lifetime);
  }

  get canEdit() {
    return inject(EDIT_MODE).isOn;
  }

  /** The sums over every repository the site's accounts own, not over this list. */
  get totals() {
    return inject(CONTENT).totals;
  }

  get errorMessage() {
    return this.errorKey.value === '' ? '' : t(this.errorKey.value);
  }

  /**
   * The one download figure a row prints, and where it came from.
   *
   * Three sources, in the order they overrule each other. A registry stands in
   * for GitHub rather than adding to it: a library is installed and an image is
   * pulled, neither goes through a releases page, and a project that publishes
   * both a package and a tagged release would otherwise have the same work
   * counted twice. The manual override still wins over both, because it exists
   * for the downloads nothing counts at all — a homebrew passed around on a
   * console — and a number typed in by hand is a correction, not a guess.
   *
   * @param {Project} project
   * @returns {{ count: number, source: string, url: string } | null}
   */
  downloads(project) {
    if (project.downloadsOverride !== null) {
      return { count: project.downloadsOverride, source: '', url: '' };
    }
    // `?? null` rather than a plain read: the static tree and the API are deployed
    // as two steps, so a page can be newer than the process answering it and a field
    // the backend has not started sending yet arrives as `undefined`. That is a row
    // without a download count, not a render that throws and leaves the tab blank.
    const fromRegistry = project.packageStats ?? null;
    if (fromRegistry !== null && fromRegistry.downloads !== null) {
      return {
        count: fromRegistry.downloads,
        source: t(`projects.registry${this.#capitalise(fromRegistry.registry)}`),
        url: fromRegistry.url,
      };
    }
    if (project.stats?.downloads) {
      return { count: project.stats.downloads, source: '', url: '' };
    }
    return null;
  }

  /** The count as the row prints it, or '' for none yet. @param {Project} project */
  downloadCount(project) {
    const count = this.downloads(project)?.count ?? 0;
    return count === 0 ? '' : compactNumber(count);
  }

  /**
   * Which registry counted the downloads, for the row's tooltip.
   *
   * @param {Project} project
   */
  downloadsLabel(project) {
    const downloads = this.downloads(project);
    if (downloads === null) return '';
    const count = compactNumber(downloads.count);
    return downloads.source === ''
      ? t('projects.downloadsCount', { count })
      : t('projects.downloadsFrom', { count, source: downloads.source });
  }

  /**
   * What kind of thing it is, where it installs from, and its status when that is
   * worth reading: every row is active until it says otherwise.
   *
   * @param {Project} project
   */
  kindLine(project) {
    const registry = project.packageStats?.registry ?? '';
    return [
      this.#capitalise(project.kind),
      registry === '' ? '' : t(`projects.registry${this.#capitalise(registry)}`),
      project.status === 'active' ? '' : t(`projects.status${this.#capitalise(project.status)}`),
    ]
      .filter((part) => part !== '')
      .join(', ');
  }

  /**
   * The licence GitHub reports. "Open source" stands in for a repository whose licence
   * the poller could not read and for a project with no repository, because a row that
   * said nothing would read as closed.
   *
   * @param {Project} project
   */
  licence(project) {
    if (!project.openSource) return t('projects.closedSource');
    return project.stats?.license || t('projects.openSource');
  }

  /**
   * Zero is left out: a stat nobody has yet is not a stat, and "0" beside a gold star
   * reads as a verdict.
   *
   * @param {Project} project
   */
  starCount(project) {
    const stars = project.stats?.stars ?? 0;
    if (stars === 0 || this.repoUrl(project) === '') return '';
    return compactNumber(stars);
  }

  /** @param {Project} project */
  starLabel(project) {
    return t('projects.starCta', { count: compactNumber(project.stats?.stars ?? 0) });
  }

  /** The year of the first commit. @param {Project} project */
  firstYear(project) {
    return project.stats?.firstCommitAt?.slice(0, 4) ?? '';
  }

  /** @param {number | null | undefined} value */
  compact(value) {
    return compactNumber(value);
  }

  /** @param {number | null | undefined} value */
  whole(value) {
    return wholeNumber(value);
  }

  /** @param {string | null | undefined} iso */
  ago(iso) {
    return relativeTime(iso);
  }

  /** The profile's own GitHub address, for the row under the list. */
  get githubUrl() {
    return inject(CONTENT).links.value.find((link) => link.kind === 'github')?.url ?? '';
  }

  /** @param {string} value */
  #capitalise(value) {
    return value.charAt(0).toUpperCase() + value.slice(1);
  }

  /** @param {Project} project */
  repoUrl(project) {
    return project.repo === '' ? '' : `https://github.com/${project.repo}`;
  }

  /**
   * Where the row goes when it is clicked. A project with no page of its own
   * still has a repository, and a row that answers the pointer and then does
   * nothing is worse than one that never offered.
   *
   * @param {Project} project
   */
  cardUrl(project) {
    return project.url === '' ? this.repoUrl(project) : project.url;
  }

  /* ── Editing ────────────────────────────────────────────────────────────── */

  get isCreating() {
    return this.editing.value === NEW_ROW;
  }

  /** @param {Project} project */
  isEditing(project) {
    return this.editing.value === project.id;
  }

  /** @param {Project} project */
  isBusy(project) {
    return this.busyId.value === project.id;
  }

  /** @param {Project} project */
  canMoveUp(project) {
    return this.rows.value.indexOf(project) > 0;
  }

  /** @param {Project} project */
  canMoveDown(project) {
    const rows = this.rows.value;
    return rows.indexOf(project) < rows.length - 1;
  }

  openNew() {
    this.errorKey.value = '';
    this.editing.value = NEW_ROW;
  }

  /** @param {Project} project */
  open(project) {
    this.errorKey.value = '';
    this.editing.value = project.id;
  }

  close() {
    this.editing.value = -1;
  }

  /** @param {Project} project */
  discard(project) {
    this.#write(project, () => inject(PROJECTS).remove(project.id));
  }

  /**
   * @param {Project} project
   * @param {-1 | 1} delta
   */
  move(project, delta) {
    const ids = moved(
      this.rows.value.map((row) => row.id),
      project.id,
      delta,
    );
    this.#write(project, () => inject(PROJECTS).reorder(ids));
  }

  /** @param {Project} project */
  refresh(project) {
    this.#write(project, () => inject(PROJECTS).refreshStats(project.id));
  }

  /**
   * @param {Project} project
   * @param {() => Promise<unknown>} write
   */
  #write(project, write) {
    this.busyId.value = project.id;
    this.errorKey.value = '';
    void write()
      .catch((cause) => {
        this.errorKey.value = failureKey(cause);
      })
      .finally(() => {
        this.busyId.value = -1;
      });
  }
}

await defineComponent({
  tag: 'projects-page',
  element: ProjectsPage,
  module: import.meta.url,
  uses: [EditOutlet, SiteHero],
});
