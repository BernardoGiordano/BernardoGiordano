import { provide, signal, tagOf } from '@srljs/core';
import { assert, mount, present, settled, unmountAll } from '@srljs/core/testing/harness.js';

import { createRoutes } from '../src/routes.js';
import { registerAppTemplateGlobals } from '../src/template-globals.js';
import { CONTENT } from '../src/services/content-service.js';
import { EDIT_MODE, EditMode } from '../src/services/edit-mode.js';
import { PROJECTS, ProjectsService } from '../src/services/projects-service.js';

/** @import { ApiClient, AuthSession } from '@srljs/core' */
/** @import { ProjectsPage } from '../src/pages/projects-page.js' */
/** @import { Editors } from '../src/services/edit-mode.js' */
/** @import { Project } from '../src/services/types.js' */

registerAppTemplateGlobals();

/** @param {boolean} signedIn */
function session(signedIn) {
  return /** @type {AuthSession} */ (/** @type {unknown} */ ({ isAuthenticated: signal(signedIn) }));
}

/**
 * The tags that `work` defines, in order.
 *
 * @param {() => Promise<unknown>} work
 * @returns {Promise<string[]>}
 */
async function tagsDefinedBy(work) {
  /** @type {string[]} */
  const tags = [];
  const define = customElements.define;
  customElements.define = (tag, element, options) => {
    tags.push(tag);
    define.call(customElements, tag, element, options);
  };
  try {
    await work();
  } finally {
    customElements.define = define;
  }
  return tags;
}

/*
 * First in the file, because a tag stays defined once anything has loaded it.
 */
describe('a reader', () => {
  it('loads every page without an editor', async () => {
    const shell = present(createRoutes().find((route) => route.path === ''), 'the shell route');
    // The guard of /blog/new turns a reader away before the page loads.
    const pages = (shell.children ?? []).filter((route) => route.path !== 'blog/new');

    const read = await tagsDefinedBy(() => Promise.all([shell, ...pages].map((route) => route.load?.())));
    assert.ok(read.includes('shell-layout') && read.includes('projects-page'), 'the pages are here');

    // An editor a page had already loaded would define nothing now.
    /** @type {Editors | undefined} */
    let editors;
    const edited = await tagsDefinedBy(async () => {
      editors = await import('../src/components/editors.js');
    });
    for (const editor of Object.values(present(editors, 'the editors'))) {
      assert.ok(edited.includes(tagOf(editor)), `${tagOf(editor)} loads with edit mode`);
    }
    assert.ok(edited.includes('ui-field'), 'and so does the field every form is made of');
  });
});

describe('EditMode', () => {
  const consoleError = console.error;

  afterEach(() => {
    console.error = consoleError;
  });

  it('is on once the editors are here, and loads them once', async () => {
    let loads = 0;
    const mode = new EditMode(session(true), () => {
      loads += 1;
      return import('../src/components/editors.js');
    });

    const ready = mode.toggle();
    assert.ok(mode.isLoading.value);
    assert.notOk(mode.isOn.value, 'a page must not show an editor that is not here yet');

    await ready;
    assert.ok(mode.isOn.value);
    assert.notOk(mode.isLoading.value);

    await mode.toggle();
    assert.notOk(mode.isOn.value);
    await mode.toggle();
    assert.ok(mode.isOn.value);
    assert.equal(loads, 1);
  });

  it('stays off and says so when the editors do not load', async () => {
    /** @type {unknown[]} */
    const logged = [];
    console.error = (cause) => logged.push(cause);
    const mode = new EditMode(session(true), () => Promise.reject(new Error('offline')));

    await mode.toggle();

    assert.notOk(mode.isOn.value);
    assert.notOk(mode.isLoading.value, 'the switch can be pressed again');
    assert.ok(mode.failed.value);
    assert.equal(logged.length, 1, 'and the cause reaches the console');
  });

  it('is off for a reader whatever the toggle says', async () => {
    const mode = new EditMode(session(false));
    await mode.toggle();
    assert.notOk(mode.isOn.value);
  });
});

describe('a page in edit mode', () => {
  /** @type {ProjectsService} */
  let projects;

  /** @type {unknown[]} */
  let sent = [];

  /** @param {number} id */
  function project(id) {
    return /** @type {Project} */ (
      /** @type {unknown} */ ({
        id,
        name: `Project ${String(id)}`,
        description: '',
        url: '',
        repo: '',
        kind: '',
        role: 'author',
        status: 'active',
        openSource: true,
        featured: false,
        platforms: [],
        tech: [],
        downloadsOverride: null,
        packageRegistry: '',
        packageName: '',
        packageStats: null,
        stats: null,
      })
    );
  }

  /** @returns {Promise<ProjectsPage>} */
  async function projectsPage() {
    await import('../src/pages/projects-page.js');
    const page = /** @type {ProjectsPage} */ (mount('<projects-page></projects-page>'));
    page.rows = projects.rows;
    await settled(page);
    return page;
  }

  /** @param {Element} within @param {string} selector */
  function press(within, selector) {
    /** @type {HTMLElement} */ (present(within.querySelector(selector), selector)).click();
  }

  beforeEach(async () => {
    sent = [];
    const client = {
      /** @param {string} path @param {unknown} body */
      put(path, body) {
        sent.push([path, body]);
        return Promise.resolve({ ...project(1), .../** @type {object} */ (body) });
      },
      /** @param {string} path @param {unknown} body */
      post(path, body) {
        sent.push([path, body]);
        return Promise.resolve({ rows: [project(2), project(1)] });
      },
    };
    projects = new ProjectsService(/** @type {ApiClient} */ (/** @type {unknown} */ (client)));
    projects.rows.value = [project(1), project(2)];

    const mode = new EditMode(session(true));
    provide(EDIT_MODE, () => mode);
    provide(PROJECTS, () => projects);
    provide(CONTENT, () => /** @type {import('../src/services/content-service.js').ContentService} */ (
      /** @type {unknown} */ ({ links: signal([]), profile: signal(null), totals: signal(null) })
    ));
    await mode.toggle();
  });

  afterEach(() => {
    unmountAll();
  });

  it('opens the editor on the row, keeps what is typed, and saves it', async () => {
    const page = await projectsPage();
    assert.equal(page.querySelectorAll('row-tools').length, 2);

    press(page, 'row-tools button');
    await settled(page);
    const name = /** @type {HTMLInputElement} */ (present(page.querySelector('project-editor input'), 'the name field'));
    assert.equal(name.value, 'Project 1');

    name.value = 'Renamed';
    name.dispatchEvent(new Event('input', { bubbles: true }));

    // Any change to the rows renders the list again, with a new view object.
    projects.rows.value = [...projects.rows.value, project(3)];
    await settled(page);
    assert.equal(page.querySelector('project-editor input'), name, 'the same form');
    assert.equal(name.value, 'Renamed');

    press(page, 'project-editor button[type="submit"]');
    await new Promise((resolve) => setTimeout(resolve));
    await settled(page);
    assert.equal(page.querySelector('project-editor'), null, 'a save closes the editor');
    assert.equal(projects.rows.value[0]?.name, 'Renamed');
  });

  it('closes the editor on cancel and hears the row tools', async () => {
    const page = await projectsPage();

    press(page, 'row-tools button');
    await settled(page);
    press(page, 'project-editor button[type="button"]');
    await settled(page);
    assert.equal(page.querySelector('project-editor'), null);

    const down = /** @type {HTMLButtonElement[]} */ ([...page.querySelectorAll('row-tools [title="site.moveDown"]')]);
    assert.notOk(down[0]?.disabled);
    assert.ok(down[1]?.disabled, 'the last row has nowhere to go');
    down[0]?.click();
    await new Promise((resolve) => setTimeout(resolve));
    assert.equal(JSON.stringify(sent), JSON.stringify([['/projects/reorder', { ids: [2, 1] }]]));
    assert.equal(projects.rows.value[0]?.id, 2);
  });
});
