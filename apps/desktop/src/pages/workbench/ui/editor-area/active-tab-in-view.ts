import type { DockviewApi, DockviewGroupPanel } from 'dockview-react'
import { revealOffset } from '../../model/reveal-tab'

/**
 * Scrolls the row of tabs `row` the least that shows all of `tab`, by the
 * rule of `revealOffset` (docs/conventions/design.md, "Editor tabs", rule 5).
 */
export function revealTab(row: Element, tab: Element) {
  const box = row.getBoundingClientRect()
  const tabBox = tab.getBoundingClientRect()
  const current = row.scrollLeft
  const start = tabBox.left - box.left - row.clientLeft + current
  const next = revealOffset(
    { start, size: tabBox.width },
    { start: current, size: row.clientWidth },
  )
  if (next === current) return
  // WebKit drops the fraction of a scroll and Chromium rounds it, so the
  // scroll goes to the whole pixel past the edge that the tab needs.
  row.scrollLeft = next > current ? Math.ceil(next) : Math.floor(next)
}

/** Scrolls the row of tabs `row` the least that shows its active tab whole. */
function revealActiveTab(row: Element) {
  const tab = row.querySelector('.dv-active-tab')
  if (tab) revealTab(row, tab)
}

/**
 * Keeps the active tab of each group of `api` in view when the row of its
 * tabs changes width: a resize of the window, a split, a move of a divider
 * or a maximize (docs/conventions/design.md, "Editor tabs", rule 5). Dockview
 * scrolls the row only when a tab becomes active, and at a resize it keeps
 * the old scroll, which can leave the active tab out of the row. The scroll
 * of the row goes to the scroll bar of dockview through its scroll event.
 * Only a change of the width scrolls: a change of the height, or a
 * notification with the same width, keeps a scroll of the user.
 *
 * @returns The end of the watch.
 */
export function keepActiveTabsInView(api: DockviewApi): () => void {
  const rows = new Map<string, Element>()
  // The last width of each row, also zero for a hidden group.
  const widths = new WeakMap<Element, number>()
  const resized = new ResizeObserver((entries) => {
    for (const { target, contentRect } of entries) {
      if (widths.get(target) === contentRect.width) continue
      widths.set(target, contentRect.width)
      revealActiveTab(target)
    }
  })
  const watch = (group: DockviewGroupPanel) => {
    const row = group.element.querySelector('.dv-tabs-container')
    if (!row || rows.has(group.id)) return
    rows.set(group.id, row)
    resized.observe(row)
  }
  const unwatch = (group: DockviewGroupPanel) => {
    const row = rows.get(group.id)
    if (row) resized.unobserve(row)
    rows.delete(group.id)
  }
  for (const group of api.groups) watch(group)
  const added = api.onDidAddGroup(watch)
  const removed = api.onDidRemoveGroup(unwatch)
  return () => {
    added.dispose()
    removed.dispose()
    resized.disconnect()
  }
}
