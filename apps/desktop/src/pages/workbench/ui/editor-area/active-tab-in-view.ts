import type { DockviewApi, DockviewGroupPanel } from 'dockview-react'
import { revealOffset } from '../../model/reveal-tab'

/**
 * Scrolls the row of tabs `row` the least that shows all of `tab`, by the
 * rule of `revealOffset` (docs/conventions/design.md, "Editor tabs", rule 5).
 */
export function revealTab(row: Element, tab: Element) {
  // A tab can report its last resize after a move took it out of this row.
  if (!row.contains(tab)) return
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

/** The views of a group up to its grid. A nested split can move as a unit. */
function branchOf(group: DockviewGroupPanel) {
  const branch: Element[] = []
  for (let el = group.element.parentElement; el; el = el.parentElement) {
    if (el.classList.contains('dv-grid-view')) break
    if (el.classList.contains('dv-view')) branch.push(el)
  }
  return branch
}

/**
 * Keeps the active tab of each group of `api` in view when its row changes
 * width or the group changes branch (docs/conventions/design.md,
 * "Editor tabs", rule 5). A change of height alone keeps the user's scroll.
 *
 * @returns The end of the watch.
 */
export function keepActiveTabsInView(api: DockviewApi): () => void {
  const rows = new Map<
    DockviewGroupPanel,
    { row: Element; branch: Element[] }
  >()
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
    if (!row || rows.has(group)) return
    rows.set(group, { row, branch: branchOf(group) })
    resized.observe(row)
  }
  const unwatch = (group: DockviewGroupPanel) => {
    const watched = rows.get(group)
    if (watched) resized.unobserve(watched.row)
    rows.delete(group)
  }
  for (const group of api.groups) watch(group)
  const added = api.onDidAddGroup(watch)
  const removed = api.onDidRemoveGroup(unwatch)
  // When dockview moves a group to a new branch, the browser resets the
  // scroll even at the same width. Other groups keep the user's scroll.
  const moved = api.onDidLayoutChange(({ reasons }) => {
    if (!reasons.has('structure')) return
    for (const [group, watched] of rows) {
      const branch = branchOf(group)
      const previous = watched.branch
      if (
        branch.length === previous.length &&
        branch.every((view, index) => view === previous[index])
      )
        continue
      watched.branch = branch
      revealActiveTab(watched.row)
    }
  })
  return () => {
    moved.dispose()
    added.dispose()
    removed.dispose()
    resized.disconnect()
  }
}
