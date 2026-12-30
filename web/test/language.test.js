import { configurePreferences, createMemoryStorage, provide } from '@srljs/core';
import { assert } from '@srljs/core/testing/harness.js';

import { inReadersLanguage } from '../src/routes.js';
import { BLOG } from '../src/services/blog-service.js';
import { LANGUAGE, Language, versionsOf } from '../src/services/language.js';

/** @import { Post, PostVersion } from '../src/services/types.js' */

const CHROME = 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/149.0 Safari/537.36';

/** @param {string} language @param {boolean} [draft] @returns {PostVersion} */
function version(language, draft = false) {
  return { language, slug: `post-${language}`, title: language, summary: '', readingMinutes: 1, draft };
}

/** @param {PostVersion[]} versions @returns {Post} The first version, which is the original. */
function post(...versions) {
  return /** @type {Post} */ (/** @type {unknown} */ ({ id: 1, ...versions[0], versions }));
}

/** @param {readonly string[]} languages @param {string} [userAgent] */
function browser(languages, userAgent = CHROME) {
  return new Language({ languages, userAgent });
}

/** @param {MouseEventInit} [init] */
const press = (init) => new MouseEvent('click', init);

describe('the language a post opens in', () => {
  const both = post(version('it'), version('en'));

  beforeEach(() => configurePreferences({ storage: createMemoryStorage() }));
  afterEach(() => configurePreferences());

  it("is the browser's, whatever its region", () => {
    assert.equal(browser(['it-IT', 'en-US']).versionFor(both).language, 'it');
    assert.equal(browser(['en-GB']).versionFor(both).language, 'en');
  });

  it('is the first the browser lists that the post is in', () => {
    assert.equal(browser(['de-DE', 'it']).versionFor(both).language, 'it');
  });

  it('is English for any other browser, and for one that says nothing', () => {
    assert.equal(browser(['fr-FR']).versionFor(both).language, 'en');
    assert.equal(browser([]).versionFor(both).language, 'en');
  });

  it("is the post's own when there is no English", () => {
    assert.equal(browser(['en']).versionFor(post(version('it'))).language, 'it');
  });

  it('is the one the reader picked, from then on', () => {
    const language = browser(['it-IT']);
    language.pick(press(), version('en'));

    assert.equal(language.versionFor(both).language, 'en');
    assert.equal(browser(['it-IT']).versionFor(both).language, 'en', 'after a reload too');
  });

  it('is never a draft while something is published', () => {
    assert.equal(browser(['en']).versionFor(post(version('it'), version('en', true))).language, 'it');
  });

  it('reads a post from an API that names no versions', () => {
    const old = /** @type {Post} */ (/** @type {unknown} */ ({ id: 1, slug: 'old', language: 'it' }));
    assert.equal(versionsOf(old).length, 1);
    assert.equal(browser(['en']).versionFor(old).slug, 'old');
  });
});

describe('a press on a link to another language', () => {
  const language = browser(['it']);

  beforeEach(() => configurePreferences({ storage: createMemoryStorage() }));
  afterEach(() => configurePreferences());

  it('opens here on a plain click, and is left to the browser otherwise', () => {
    assert.ok(language.pick(press(), version('en')));
    assert.notOk(language.pick(press({ metaKey: true }), version('en')));
    assert.notOk(language.pick(press({ button: 1 }), version('en')));
  });

  it('counts as a choice in a new tab, and not on the right button', () => {
    const both = post(version('it'), version('en'));

    language.pick(press({ button: 2 }), version('en'));
    assert.equal(language.versionFor(both).language, 'it');

    language.pick(press({ button: 1 }), version('en'));
    assert.equal(language.versionFor(both).language, 'en');
  });
});

describe('the post route', () => {
  /** @param {Language} language @param {Record<string, Post>} posts */
  function site(language, posts) {
    provide(LANGUAGE, () => language);
    provide(BLOG, () => /** @type {import('../src/services/blog-service.js').BlogService} */ (/** @type {unknown} */ ({
      /** @param {string} slug */
      post: (slug) => Promise.resolve(posts[slug] ?? null),
    })));
  }

  /** @param {string} slug */
  const enter = (slug) => inReadersLanguage({ params: { slug } });

  const versions = [version('it'), version('en')];
  const posts = {
    'post-it': post(...versions),
    'post-en': /** @type {Post} */ ({ ...post(...versions), ...version('en') }),
  };

  beforeEach(() => configurePreferences({ storage: createMemoryStorage() }));
  afterEach(() => configurePreferences());

  it("sends a reader to their language, from either one's URL", async () => {
    site(browser(['it-IT']), posts);
    assert.equal(await enter('post-en'), '/blog/post-it');
    assert.equal(await enter('post-it'), true);

    site(browser(['fr']), posts);
    assert.equal(await enter('post-it'), '/blog/post-en');
    assert.equal(await enter('post-en'), true);
  });

  it('leaves a crawler and the prerender at the URL they asked for', async () => {
    for (const agent of ['Mozilla/5.0 (compatible; Googlebot/2.1)', 'srl server render', `${CHROME} HeadlessChrome/149`]) {
      site(browser(['en-US'], agent), posts);
      assert.equal(await enter('post-it'), true);
    }
  });

  it('leaves the author at a draft, and a wrong address at its own page', async () => {
    const draft = /** @type {Post} */ ({ ...post(version('it'), version('en', true)), ...version('en', true) });
    site(browser(['it']), { 'post-en': draft });

    assert.equal(await enter('post-en'), true);
    assert.equal(await enter('nothing'), true);
  });
});
