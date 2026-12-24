/**
 * Give the focus to `element` when nothing has it any more. A page that re-renders
 * under the reader drops the focus to the body, and Tab would start from the top.
 *
 * @param {Element | null | undefined} element
 */
export function takeFocus(element) {
  const active = document.activeElement;
  if (active !== null && active !== document.body && active.isConnected && !active.matches(':disabled')) return;
  if (element instanceof HTMLElement) element.focus();
}
