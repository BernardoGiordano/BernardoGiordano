import { provide, signal } from '@srljs/core';
import { assert, mount, present, settled, unmountAll } from '@srljs/core/testing/harness.js';

import { networkName, unbroken } from '../src/format.js';
import { registerAppTemplateGlobals } from '../src/template-globals.js';
import { ProjectsPage } from '../src/pages/projects-page.js';
import { CONTENT } from '../src/services/content-service.js';
import { EDIT_MODE } from '../src/services/edit-mode.js';

/** @import { Project } from '../src/services/types.js' */

registerAppTemplateGlobals();

/** @param {Partial<Project>} fields @returns {Project} */
function project(fields) {
  return /** @type {Project} */ (
    /** @type {unknown} */ ({
      id: 1,
      name: 'One',
      description: '',
      url: '',
      repo: 'owner/one',
      kind: 'tool',
      status: 'active',
      openSource: true,
      platforms: ['Web'],
      downloadsOverride: null,
      packageStats: null,
      stats: { stars: 12, forks: 0, downloads: 0, license: 'MIT' },
      ...fields,
    })
  );
}

describe('projects-page', () => {
  /** @param {readonly Project[]} rows */
  async function show(rows) {
    const page = /** @type {ProjectsPage} */ (mount('<projects-page></projects-page>'));
    page.rows = signal(rows);
    await settled(page);
    return page;
  }

  beforeEach(() => {
    provide(EDIT_MODE, () => /** @type {any} */ ({ isOn: signal(false) }));
    provide(CONTENT, () => /** @type {any} */ ({ links: signal([]), profile: signal(null), totals: signal(null) }));
  });

  afterEach(() => unmountAll());

  it('makes the row one link, and keeps the star link reachable in it', async () => {
    const page = await show([project({})]);
    const row = present(page.querySelector('.item-cover'), 'the row');
    assert.equal(row.getAttribute('data-item'), 'One');
    assert.equal(row.querySelector('.item-target')?.getAttribute('href'), 'https://github.com/owner/one');
    assert.equal(row.querySelectorAll('a').length, 2);
  });

  it('prints a dash for a count of nothing', async () => {
    const page = await show([project({ packageStats: /** @type {any} */ ({ registry: 'homebrew', downloads: 0 }) })]);
    assert.equal(page.querySelectorAll('.none').length, 2, 'the downloads and the forks');
  });

  it('says where it installs from, and a status only when it is news', async () => {
    const page = await show([]);
    const packaged = project({ packageStats: /** @type {any} */ ({ registry: 'npm', downloads: 3 }) });
    // The suite has no catalogue, so a message is its key.
    assert.equal(page.kindLine(packaged), 'Tool, projects.registryNpm');
    assert.equal(page.kindLine(project({ status: 'archived' })), 'Tool, projects.statusArchived');
  });
});

describe('format', () => {
  it('keeps a hyphenated word on one line, and leaves a dash alone', () => {
    assert.equal(unbroken('an Angular-style one - with 3-4 parts'), 'an Angular-\u2060style one - with 3-4 parts');
  });

  it('names a network, and falls back to the label', () => {
    assert.equal(networkName({ kind: 'github', label: 'BernardoGiordano' }), 'GitHub');
    assert.equal(networkName({ kind: 'link', label: 'My page' }), 'My page');
  });
});
