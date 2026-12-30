import { inject, guard, AUTH_SESSION } from '@srljs/core';

import { postHead, sectionHead, siteHead } from './head.js';
import { ART } from './services/art-service.js';
import { BLOG } from './services/blog-service.js';
import { CONTENT } from './services/content-service.js';
import { CV } from './services/cv-service.js';
import { LANGUAGE, postPath, versionsOf } from './services/language.js';
import { PROJECTS } from './services/projects-service.js';
import { LoginPage } from './pages/login-page.js';
import { NotFoundPage } from './pages/not-found-page.js';

/** @import { RouteDef, RouteMatch, RouteResolver } from '@core/navigation/types.js' */

/*
 * The data each level renders, read inside the navigation (ADR-0145). The router
 * commits a screen only once its data is there, so `navigationSettled()` means the
 * data is on screen, and a failed read fails the navigation.
 *
 * A resolver reads nothing but its context and the services, so a test or a
 * prerender can run it without mounting a page. The services stay the cache. A
 * level whose data other components also edit resolves to the service's signals,
 * and a level that owns its data resolves to a plain record.
 */

/** @type {RouteResolver} */
export const siteContent = ({ signal }) => inject(CONTENT).load(signal);

/** @type {RouteResolver} */
export const projectRows = ({ signal }) => inject(PROJECTS).load(signal);

/** @type {RouteResolver} */
export const artRows = ({ signal }) => inject(ART).load(signal);

/** @type {RouteResolver} */
export const cvSections = ({ signal }) => inject(CV).load(signal);

/** @type {RouteResolver} */
export const postList = ({ params, signal }) => inject(BLOG).list({ tag: params.tag }, signal);

/** @type {RouteResolver} */
export const postBySlug = ({ params, signal }) => inject(BLOG).post(params.slug ?? '', signal);

/**
 * The post page and its parser. The parser loads with the page, so the post's body
 * renders inside the navigation rather than after it.
 */
const loadPostPage = () =>
  Promise.all([
    import('./pages/post-page.js'),
    import('./components/md-body.js').then((m) => m.loadMarkdown()),
  ]).then(([m]) => m.PostPage);

/**
 * Sends a reader to the post in their language. The service keeps the post, so the
 * resolver after this reads it from there. A draft stays where it was asked for, because
 * only its author can.
 *
 * @param {Pick<RouteMatch, 'params'>} match
 * @returns {Promise<true | string>}
 */
export async function inReadersLanguage({ params }) {
  const language = inject(LANGUAGE);
  if (!language.hasReader) return true;

  // The page loads beside the post, and not after it. The route reports a failure.
  loadPostPage().catch(() => {});
  const slug = params.slug ?? '';
  const post = await inject(BLOG).post(slug);
  if (post === null || versionsOf(post).some((version) => version.slug === slug && version.draft)) return true;

  const wanted = language.versionFor(post).slug;
  return wanted === slug ? true : postPath(wanted);
}

/**
 * The blog list filtered to one tag, or the whole list for an empty name.
 *
 * @param {string} name
 */
export function tagPath(name) {
  return name === '' ? '/blog' : `/blog/tag/${encodeURIComponent(name)}`;
}

/**
 * Four tabs are four routes, so every one of them is a URL somebody can send.
 * The shell is a layout route: the bar and the footer outlive every
 * navigation inside it, and only /login renders without them.
 *
 * The shell's head is the site's, and each tab and post writes its own over it.
 * /login keeps the head index.html carries.
 *
 * @returns {RouteDef[]}
 */
export function createRoutes() {
  const blogPage = () => import('./pages/blog-page.js').then((m) => m.BlogPage);

  return [
    { path: '/login', component: LoginPage },

    {
      path: '',
      load: () => import('./pages/shell-layout.js').then((m) => m.ShellLayout),
      resolve: { site: siteContent },
      head: ({ pathname }) => siteHead(pathname),
      children: [
        { path: '', redirect: '/projects' },
        {
          path: 'projects',
          load: () => import('./pages/projects-page.js').then((m) => m.ProjectsPage),
          resolve: { rows: projectRows },
          head: sectionHead('Projects'),
        },
        {
          path: 'art',
          load: () => import('./pages/art-page.js').then((m) => m.ArtPage),
          resolve: { rows: artRows },
          head: sectionHead('Art'),
        },
        {
          path: 'cv',
          load: () => import('./pages/cv-page.js').then((m) => m.CvPage),
          resolve: { sections: cvSections },
          head: sectionHead('CV'),
        },
        { path: 'blog', load: blogPage, resolve: { list: postList }, head: sectionHead('Blog') },
        { path: 'blog/tag/:tag', load: blogPage, resolve: { list: postList }, head: sectionHead('Blog') },
        // Before `blog/:slug`, which would otherwise match it and look for a post
        // called "new". First match wins, and the order here is that order.
        {
          // The only route with an entry guard. Not access control — the write it
          // would attempt is refused by api/ either way — but a signed-out
          // visitor typing this address gets an editor whose save can only fail,
          // and the list is the honest answer instead.
          path: 'blog/new',
          load: () => import('./pages/new-post-page.js').then((m) => m.NewPostPage),
          canActivate: guard(() => inject(AUTH_SESSION).isAuthenticated.value, '/blog'),
          canDeactivate: ({ element }) => mayLeave(element),
        },
        {
          path: 'blog/:slug',
          load: loadPostPage,
          canActivate: inReadersLanguage,
          resolve: { post: postBySlug },
          head: postHead,
          canDeactivate: ({ element }) => mayLeave(element),
        },
        {
          path: 'privacy',
          load: () => import('./pages/privacy-page.js').then((m) => m.PrivacyPage),
          head: sectionHead('Privacy'),
        },
        { path: '*', component: NotFoundPage },
      ],
    },
  ];
}

/**
 * A page with an open editor gets asked whether it may go. Duck-typed rather
 * than imported: the guard is installed here, and importing the two page modules
 * to name a method would load both of them at startup — which is the whole point
 * of `load` being lazy.
 *
 * @param {HTMLElement | null} element
 * @returns {boolean}
 */
function mayLeave(element) {
  if (element === null) return true;
  const page = /** @type {{ mayLeave?: () => boolean }} */ (/** @type {unknown} */ (element));
  return typeof page.mayLeave === 'function' ? page.mayLeave() : true;
}
