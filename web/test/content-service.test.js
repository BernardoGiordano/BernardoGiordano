import { assert } from '@srljs/core/testing/harness.js';
import { ContentService } from '../src/services/content-service.js';

/** @import { ApiClient } from '@srljs/core' */

/**
 * @returns {{ calls: Array<{ signal: AbortSignal | undefined, resolve: (body: unknown) => void, reject: (cause: unknown) => void }>, client: ApiClient }}
 */
function fakeClient() {
  /** @type {Array<{ signal: AbortSignal | undefined, resolve: (body: unknown) => void, reject: (cause: unknown) => void }>} */
  const calls = [];
  const client = {
    /**
     * @param {string} _path
     * @param {unknown} _query
     * @param {AbortSignal} [signal]
     */
    get(_path, _query, signal) {
      return new Promise((resolve, reject) => {
        calls.push({ signal, resolve, reject });
      });
    },
  };
  return { calls, client: /** @type {ApiClient} */ (/** @type {unknown} */ (client)) };
}

/** @param {string} name */
function site(name) {
  return {
    profile: { name },
    links: [{ id: 1, label: name }],
    totals: { stars: 1, downloads: 2 },
  };
}

function tick() {
  return Promise.resolve();
}

describe('ContentService', () => {
  it('fills its signals and resolves to them', async () => {
    const { calls, client } = fakeClient();
    const service = new ContentService(client);

    const loaded = service.load();
    await tick();
    calls[0]?.resolve(site('shell'));

    assert.equal(await loaded, service.site, 'the shell gets the signals the rail edits');
    assert.equal(service.profile.value?.name, 'shell');
    assert.equal(service.links.value.length, 1);
    assert.equal(service.totals.value?.downloads, 2);
    assert.equal(service.newsletter.value, false, 'a backend that does not say has no newsletter');
  });

  it('asks again on every call', async () => {
    const { calls, client } = fakeClient();
    const service = new ContentService(client);

    // /site answers differently for a session that can edit, and the shell is
    // entered again after a sign-in.
    const first = service.load();
    await tick();
    calls[0]?.resolve(site('anonymous'));
    await first;

    const second = service.load();
    await tick();
    calls[1]?.resolve(site('signed in'));
    await second;

    assert.equal(calls.length, 2);
    assert.equal(service.profile.value?.name, 'signed in');
  });

  it('rejects a failed read and keeps the shell it has', async () => {
    const { calls, client } = fakeClient();
    const service = new ContentService(client);

    const first = service.load();
    await tick();
    calls[0]?.resolve(site('kept'));
    await first;

    const second = service.load();
    await tick();
    calls[1]?.reject(new Error('offline'));

    await assert.rejects(() => second, 'offline');
    assert.equal(service.profile.value?.name, 'kept', 'a failure is not an empty rail');
  });

  it('writes nothing for a read whose navigation was superseded', async () => {
    const { calls, client } = fakeClient();
    const service = new ContentService(client);
    const navigation = new AbortController();

    const read = service.load(navigation.signal);
    await tick();
    navigation.abort();
    calls[0]?.resolve(site('late'));

    await assert.rejects(() => read);
    assert.equal(service.profile.value, null, 'the late answer is dropped');
  });
});
