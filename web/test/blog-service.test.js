import { ApiError } from '@srljs/core';
import { assert } from '@srljs/core/testing/harness.js';
import { BlogService } from '../src/services/blog-service.js';

/** @import { ApiClient } from '@srljs/core' */

/**
 * An `ApiClient` that answers when a case says so, and remembers what it was
 * asked with.
 *
 * @returns {{ calls: Array<{ path: string, query: unknown, resolve: (body: unknown) => void, reject: (cause: unknown) => void }>, client: ApiClient }}
 */
function fakeClient() {
  /** @type {Array<{ path: string, query: unknown, resolve: (body: unknown) => void, reject: (cause: unknown) => void }>} */
  const calls = [];
  const client = {
    /**
     * @param {string} path
     * @param {unknown} query
     */
    get(path, query) {
      return new Promise((resolve, reject) => {
        calls.push({ path, query, resolve, reject });
      });
    },
  };
  return { calls, client: /** @type {ApiClient} */ (/** @type {unknown} */ (client)) };
}

/** One microtask, which is all a synchronous request start needs to have happened. */
function tick() {
  return Promise.resolve();
}

describe('BlogService', () => {
  it('sends the tag and offset the list asks for', async () => {
    const { calls, client } = fakeClient();
    const service = new BlogService(client);

    void service.list({ tag: 'x', offset: 24 });
    await tick();

    assert.equal(calls[0]?.path, '/posts');
    assert.equal(JSON.stringify(calls[0]?.query), JSON.stringify({ tag: 'x', offset: 24, limit: 12 }));
  });

  it('keeps a post it has read', async () => {
    const { calls, client } = fakeClient();
    const service = new BlogService(client);

    const first = service.post('a-post');
    await tick();
    calls[0]?.resolve({ id: 1, slug: 'a-post' });
    await first;

    const again = await service.post('a-post');
    assert.equal(again?.id, 1);
    assert.equal(calls.length, 1, 'the second read is a map lookup');
  });

  it('answers null for a slug nothing answers for', async () => {
    const { calls, client } = fakeClient();
    const service = new BlogService(client);

    const read = service.post('no-such-post');
    await tick();
    calls[0]?.reject(new ApiError(404, 'not_found', '/posts/no-such-post'));

    assert.equal(await read, null, 'a typed URL is a page that says so, not a failed navigation');
  });

  it('rejects every other failure', async () => {
    const { calls, client } = fakeClient();
    const service = new BlogService(client);

    const read = service.post('a-post');
    await tick();
    calls[0]?.reject(new ApiError(503, 'http_503', '/posts/a-post'));

    await assert.rejects(() => read, '503');
  });
});
