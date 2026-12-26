/**
 * How a row of a file in a side bar view opens its tab
 * (docs/architecture/workbench.md, "Tabs"): a click or Enter opens a
 * preview, a double-click keeps the tab, and a click with Alt (Option on
 * macOS) opens a normal tab to the side, as in VS Code.
 */
export type RowOpen = 'preview' | 'keep' | 'side'

/**
 * The open of a click on a row. None for the second click of a double-click
 * with Alt, whose first click opened the tab to the side already: each
 * other open to the side adds a group.
 */
export function clickOpen(event: {
  altKey: boolean
  detail: number
}): RowOpen | undefined {
  if (!event.altKey) return 'preview'
  return event.detail > 1 ? undefined : 'side'
}

/** Whether a key opens the menu of the focused row: the Menu key or Shift+F10. */
export const isMenuKey = (event: { key: string; shiftKey: boolean }) =>
  event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')

/**
 * Opens the menu of `row` at its start, as a right-click there would.
 * WebKit sends no `contextmenu` event for the menu keys.
 */
export function openRowMenu(row: Element) {
  const { left, bottom } = row.getBoundingClientRect()
  row.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: left + 16,
      clientY: bottom,
    }),
  )
}
