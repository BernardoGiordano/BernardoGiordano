import { resolvedTheme, setTheme } from '@srljs/core';

/** The other theme. A choice that matches the system goes back to following it. */
export function switchTheme() {
  const next = resolvedTheme.value === 'dark' ? 'light' : 'dark';
  const system = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  setTheme(next === system ? 'system' : next);
}
