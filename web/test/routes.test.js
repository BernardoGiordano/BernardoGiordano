import { provide } from '@srljs/core';
import { assert } from '@srljs/core/testing/harness.js';

import { createRoutes, postBySlug, postList, projectRows, tagPath } from '../src/routes.js';
import { BLOG } from '../src/services/blog-service.js';
import { PROJECTS, ProjectsService } from '../src/services/projects-service.js';

/** @import { ApiClient } from '@srljs/core' */
/** @import { RouteDef } from '@core/navigation/types.js' */

/**
 * An `ApiClient` that answers every read with `answer`, and counts the reads.
 *
 * @param {() => Promise<unknown>} answer
 */
function fakeClient(answer) {
  const client = {
    reads: 0,
    get() {
      client.reads += 1;
      return answer();
    },
  };
  return client;
}

/**
 * What the router hands a resolver, built by hand.
 *
 * @param {Record<string, string>} [params]
 */
function context(params = {}) {
  return { route: /** @type {RouteDef} */ ({ path: '' }), params, signal: new AbortController().signal };
}

/*
 * A resolver reads nothing but its context and the services, so these run it
 * the way a prerender would, with no router and no page.
 */
describe('route resolvers', () => {
  it('resolve the projects tab to the service rows, read once', async () => {
    const client = fakeClient(() => Promise.resolve({ rows: [{ id: 7 }] }));
    const service = new ProjectsService(/** @type {ApiClient} */ (/** @type {unknown} */ (client)));
    provide(PROJECTS, () => service);

    const first = await projectRows(context());
    const second = await projectRows(context());

    assert.equal(first, service.rows, 'the signal the editor writes to');
    assert.equal(second, service.rows);
    assert.equal(service.rows.value[0]?.id, 7);
    assert.equal(client.reads, 1, 'a tab visited again shows what it showed');
  });

  it('fail the navigation when a read fails, and read again on the next one', async () => {
    let fail = true;
    const client = fakeClient(() => (fail ? Promise.reject(new Error('offline')) : Promise.resolve({ rows: [] })));
    provide(PROJECTS, () => new ProjectsService(/** @type {ApiClient} */ (/** @type {unknown} */ (client))));

    await assert.rejects(() => Promise.resolve(projectRows(context())), 'offline');
    fail = false;
    await projectRows(context());

    assert.equal(client.reads, 2, 'a failure is not kept');
  });

  it('read the post the slug names, and the list the tag names', async () => {
    /** @type {unknown[]} */
    const asked = [];
    provide(BLOG, () => /** @type {import('../src/services/blog-service.js').BlogService} */ (/** @type {unknown} */ ({
      /** @param {string} slug */
      post: (slug) => Promise.resolve(asked.push(['post', slug])),
      /** @param {{ tag?: string }} query */
      list: (query) => Promise.resolve(asked.push(['list', query.tag])),
    })));

    await postBySlug(context({ slug: 'a-post' }));
    await postList(context({ tag: 'games' }));
    await postList(context());

    assert.equal(JSON.stringify(asked), JSON.stringify([['post', 'a-post'], ['list', 'games'], ['list', null]]));
  });

  it('put the tag in the path', () => {
    assert.equal(tagPath(''), '/blog');
    assert.equal(tagPath('3ds homebrew'), '/blog/tag/3ds%20homebrew');
  });
});

describe('post route', () => {
  // The prerender waits for the navigation, so the body has to render inside it.
  it('loads the markdown parser with the page', async () => {
    const shell = createRoutes().find((route) => route.path === '');
    const post = shell?.children?.find((route) => route.path === 'blog/:slug');
    await post?.load?.();

    const body = /** @type {HTMLElement & { markdown: string }} */ (document.createElement('md-body'));
    body.markdown = '# Rendered at once';

    assert.equal(body.querySelector('h1')?.textContent, 'Rendered at once');
  });
});
