/** A part of a row on its axis: where it starts and how long it is. */
export interface Span {
  start: number
  size: number
}

/**
 * The scroll of a row of tabs that shows all of `tab` with the least move,
 * as VS Code reveals its active tab (docs/conventions/design.md, "Editor
 * tabs", rule 5). A tab that is cut at the start of `view`, or that is not
 * shorter than it, starts at its start; a tab cut at its end ends at its
 * end; a tab that shows keeps the scroll.
 */
export function revealOffset(tab: Span, view: Span): number {
  if (tab.start < view.start || tab.size >= view.size) return tab.start
  const end = tab.start + tab.size
  if (end > view.start + view.size) return end - view.size
  return view.start
}
