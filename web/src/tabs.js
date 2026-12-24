/** The site's sections, in the order the bar shows them. A tab's number is its key. */
export const TABS = /** @type {const} */ ([
  { key: 'projects', path: '/projects' },
  { key: 'art', path: '/art' },
  { key: 'cv', path: '/cv' },
  { key: 'blog', path: '/blog' },
]);

/**
 * The index of the tab a path is inside, blog posts included, or -1.
 *
 * @param {string} path
 */
export function tabAt(path) {
  return TABS.findIndex((tab) => path === tab.path || path.startsWith(`${tab.path}/`));
}
