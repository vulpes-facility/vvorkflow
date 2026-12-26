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

/** The position of a row before dockview changes the splits. */
function positionOf(group: DockviewGroupPanel, row: Element) {
  const active = group.activePanel
  return {
    branch: branchOf(group),
    active,
    index: active ? group.panels.indexOf(active) : -1,
    count: group.size,
    width: row.clientWidth,
    scroll: row.scrollLeft,
  }
}

/**
 * Keeps the active tab of each group of `api` in view when its row changes
 * width or the group changes branch (docs/conventions/design.md,
 * "Editor tabs", rule 5). A change of height alone keeps the user's scroll.
 *
 * @returns The end of the watch.
 */
export function keepActiveTabsInView(api: DockviewApi): () => void {
  const rows = new Map<DockviewGroupPanel, Element>()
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
    rows.set(group, row)
    resized.observe(row)
  }
  const unwatch = (group: DockviewGroupPanel) => {
    const row = rows.get(group)
    if (row) resized.unobserve(row)
    rows.delete(group)
  }
  for (const group of api.groups) watch(group)
  const added = api.onDidAddGroup(watch)
  const removed = api.onDidRemoveGroup(unwatch)
  // During a split, dockview removes a group before it puts it back.
  // Its sibling can briefly fill the space and lose part of its scroll.
  const before = new Map<Element, ReturnType<typeof positionOf>>()
  const moving = api.onWillMutateLayout(({ kind }) => {
    if (kind !== 'add' && kind !== 'remove' && kind !== 'move') return
    for (const [group, row] of rows) before.set(row, positionOf(group, row))
  })
  const moved = api.onDidMutateLayout(() => {
    for (const [group, row] of rows) {
      const saved = before.get(row)
      if (!saved) continue
      const branch = branchOf(group)
      if (
        branch.length !== saved.branch.length ||
        branch.some((view, index) => view !== saved.branch[index])
      ) {
        revealActiveTab(row)
      } else if (
        // The same tab can move to another place in its own row.
        saved.active &&
        group.activePanel === saved.active &&
        group.panels[saved.index] === saved.active &&
        group.size === saved.count &&
        row.clientWidth === saved.width &&
        row.scrollLeft < saved.scroll
      ) {
        row.scrollLeft = saved.scroll
      }
    }
    before.clear()
  })
  return () => {
    moving.dispose()
    moved.dispose()
    added.dispose()
    removed.dispose()
    resized.disconnect()
  }
}
