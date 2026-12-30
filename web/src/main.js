import {
  inject,
  provide,
  configureTheme,
  API_CLIENT,
  ApiClient,
  AUTH_SESSION,
  AuthSession,
  sessionFetch,
  startApplication,
  registerServiceWorker,
} from '@srljs/core';

import { BffCookieTokenStore } from './auth/bff-cookie-store.js';
import { noteFirstPrint } from './entrance.js';
import { registerAppTemplateGlobals } from './template-globals.js';
import { ART, ArtService } from './services/art-service.js';
import { BLOG, BlogService } from './services/blog-service.js';
import { CONTENT, ContentService } from './services/content-service.js';
import { CV, CvService } from './services/cv-service.js';
import { EDIT_MODE, EditMode } from './services/edit-mode.js';
import { KEYBOARD, Keyboard } from './services/keyboard.js';
import { LANGUAGE, Language } from './services/language.js';
import { MEDIA, MediaService } from './services/media-service.js';
import { PROJECTS, ProjectsService } from './services/projects-service.js';
import { VISITS, VisitsService } from './services/visits-service.js';

/**
 * FastAPI answers `{ "detail": "slug_taken" }`, where `ApiClient` reads
 * `{ "error": ... }` by default. Mapped once here so a screen can branch on
 * `error.code` rather than on the status alone.
 *
 * @param {number} status
 * @param {unknown} body
 * @returns {string}
 */
function fastApiCode(status, body) {
  const detail = typeof body === 'object' && body !== null ? /** @type {{ detail?: unknown }} */ (body).detail : undefined;
  return typeof detail === 'string' ? detail : `http_${String(status)}`;
}

await startApplication({
  configure: () => {
    configureTheme({ defaultTheme: 'system' });
    registerAppTemplateGlobals();
    noteFirstPrint();
  },

  providers: (manifest) => {
    provide(AUTH_SESSION, () => new AuthSession(new BffCookieTokenStore('/auth')));

    // Every service below calls the API, so a manifest without one is a broken
    // deploy rather than a site with no data.
    const apiBaseUrl = manifest.auth?.apiBaseUrl;
    if (apiBaseUrl === undefined) {
      throw new Error('app.manifest.json has no auth.apiBaseUrl, and every service here calls the API.');
    }
    provide(API_CLIENT, () => new ApiClient(apiBaseUrl, { fetch: sessionFetch, errorCode: fastApiCode }));

    provide(CONTENT, () => new ContentService(inject(API_CLIENT)));
    provide(PROJECTS, () => new ProjectsService(inject(API_CLIENT)));
    provide(ART, () => new ArtService(inject(API_CLIENT)));
    provide(CV, () => new CvService(inject(API_CLIENT)));
    provide(BLOG, () => new BlogService(inject(API_CLIENT)));
    provide(VISITS, () => new VisitsService(inject(API_CLIENT)));
    provide(MEDIA, () => new MediaService(inject(AUTH_SESSION)));
    provide(EDIT_MODE, () => new EditMode(inject(AUTH_SESSION)));
    provide(KEYBOARD, () => new Keyboard());
    provide(LANGUAGE, () => new Language());
  },

  /* Before the first route resolves, so a reload on /blog/<slug> does not paint
     the signed-out bar and then swap in the edit controls. */
  ready: () => inject(AUTH_SESSION).init(),

  root: { load: () => import('./app-root.js').then((m) => m.AppRoot) },
});

/* srl registers the worker once the first navigation has settled and the page has
   loaded, so its install never competes with the first view. A dev origin serves
   no /sw.js, and the call resolves null there. */
void registerServiceWorker();
