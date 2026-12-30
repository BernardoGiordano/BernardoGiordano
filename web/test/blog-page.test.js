import { provide, signal } from '@srljs/core';
import { assert, mount, settled, unmountAll } from '@srljs/core/testing/harness.js';

import { registerAppTemplateGlobals } from '../src/template-globals.js';
import { BlogPage } from '../src/pages/blog-page.js';
import { BLOG } from '../src/services/blog-service.js';
import { CONTENT } from '../src/services/content-service.js';
import { EDIT_MODE } from '../src/services/edit-mode.js';

/** @import { PostList, PostSummary } from '../src/services/types.js' */

registerAppTemplateGlobals();

/** @param {number} id @returns {PostSummary} */
function post(id) {
  return /** @type {PostSummary} */ (
    /** @type {unknown} */ ({ id, slug: `post-${String(id)}`, title: `Post ${String(id)}`, tags: [] })
  );
}

/** @param {readonly PostSummary[]} rows @param {number} total @returns {PostList} */
function list(rows, total) {
  return { rows, total, tags: [] };
}

/** One task, so every promise the read chained has settled. */
function flush() {
  return new Promise((resolve) => setTimeout(resolve));
}

/** @type {Array<{ offset: number | undefined, resolve: (page: PostList) => void }>} */
let reads = [];

describe('blog-page', () => {
  beforeEach(() => {
    reads = [];
    provide(EDIT_MODE, () => /** @type {import('../src/services/edit-mode.js').EditMode} */ (
      /** @type {unknown} */ ({ isOn: signal(false) })
    ));
    provide(CONTENT, () => /** @type {import('../src/services/content-service.js').ContentService} */ (
      /** @type {unknown} */ ({ newsletter: signal(false) })
    ));
    provide(BLOG, () => /** @type {import('../src/services/blog-service.js').BlogService} */ (
      /** @type {unknown} */ ({
        /** @param {{ offset?: number }} query */
        list: (query) => new Promise((resolve) => reads.push({ offset: query.offset, resolve })),
      })
    ));
  });

  afterEach(() => {
    unmountAll();
  });

  it('renders the list the route resolved, with no loading line', async () => {
    const page = /** @type {BlogPage} */ (mount('<blog-page></blog-page>'));
    page.list = list([post(1), post(2)], 2);
    await settled(page);

    assert.equal(page.querySelectorAll('li').length, 2);
    assert.notOk(page.hasMore);
  });

  it('adds the next page under the list, and drops it with a new list', async () => {
    const page = /** @type {BlogPage} */ (mount('<blog-page></blog-page>'));
    page.list = list([post(1)], 3);

    page.loadMore();
    assert.equal(reads[0]?.offset, 1, 'asks for the page after the rows on screen');
    reads[0]?.resolve(list([post(2)], 3));
    await flush();
    assert.sameArray(page.rows.map((row) => row.id), [1, 2]);

    // /blog/tag/a to /blog/tag/b assigns a new list to the same page.
    page.list = list([post(9)], 1);
    assert.sameArray(page.rows.map((row) => row.id), [9]);
  });

  it('drops a page that arrives for a list already replaced', async () => {
    const page = /** @type {BlogPage} */ (mount('<blog-page></blog-page>'));
    page.list = list([post(1)], 3);

    page.loadMore();
    page.list = list([post(9)], 1);
    reads[0]?.resolve(list([post(2)], 3));
    await flush();

    assert.sameArray(page.rows.map((row) => row.id), [9]);
    assert.notOk(page.isLoadingMore.value);
  });
});
