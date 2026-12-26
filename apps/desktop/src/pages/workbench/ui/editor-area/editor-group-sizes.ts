import type { DockviewApi, DockviewGroupPanel } from 'dockview-react'

// A maximized group hides its siblings. The workspace journal and the keys
// that focus a group still need their positions in the original split.
const beforeMaximize = new WeakMap<
  DockviewGroupPanel,
  {
    top: number
    left: number
    width: number
    height: number
  }
>()

export function groupRect(dock: DockviewApi, group: DockviewGroupPanel) {
  const saved = dock.hasMaximizedGroup() && beforeMaximize.get(group)
  if (!saved) return group.element.getBoundingClientRect()
  return {
    ...saved,
    width: saved.width * dock.width,
    height: saved.height * dock.height,
  }
}

export function toggleGroupSize(dock: DockviewApi, group: DockviewGroupPanel) {
  if (group.api.isMaximized()) return group.api.exitMaximized()
  if (dock.groups.length < 2 || !dock.width || !dock.height) return
  for (const item of dock.groups) {
    const { top, left, width, height } = groupRect(dock, item)
    beforeMaximize.set(item, {
      top,
      left,
      width: width / dock.width,
      height: height / dock.height,
    })
  }
  // Dockview restores the hidden views in pixels. If the window changed
  // size, restore the proportions of each split, from the outside in.
  const { width, height } = dock
  const splits =
    group.element
      .closest('.dv-grid-view')
      ?.querySelectorAll('.dv-split-view-container') ?? []
  const saved = new Map<Element, number>()
  for (const split of splits) {
    const { axis, views } = partsOf(split)
    for (const view of views)
      saved.set(view, view.getBoundingClientRect()[axis])
  }
  const restore = dock.onDidMaximizedGroupChange(({ isMaximized }) => {
    if (isMaximized) return
    restore.dispose()
    if (width === dock.width && height === dock.height) return
    for (const split of splits) resizeSplit(dock, split, { saved })
  })
  group.api.maximize()
}

// When every group on a side is split again along this axis, no panel
// spans that side. Use Dockview's own divider to move the entire branch.
// Keep these events on the divider, with no system pointer or click.
function moveDivider(
  divider: Element,
  axis: 'width' | 'height',
  delta: number,
) {
  const move = axis === 'width' ? { clientX: delta } : { clientY: delta }
  const send = (type: string, init: PointerEventInit) =>
    divider.dispatchEvent(
      new PointerEvent(type, { bubbles: true, pointerId: -1, ...init }),
    )
  send('pointerdown', { buttons: 1 })
  try {
    send('pointermove', { ...move, buttons: 1 })
  } finally {
    send('pointerup', move)
  }
}

/** Dockview places its dividers and views in two parallel lists. */
function partsOf(split: Element) {
  const axis: 'width' | 'height' = split.classList.contains('dv-horizontal')
    ? 'width'
    : 'height'
  const views = Array.from(
    split.querySelectorAll(':scope > .dv-view-container > .dv-view'),
  )
  return { axis, views }
}

function resizeSplit(
  dock: DockviewApi,
  split: Element,
  {
    divider,
    saved,
  }: { divider?: Element; saved?: ReadonlyMap<Element, number> } = {},
) {
  const { axis, views } = partsOf(split)
  const start = divider
    ? Array.from(divider.parentElement!.children).indexOf(divider)
    : 0
  const parts = divider ? views.slice(start, start + 2) : views
  if (parts.length < 2) return
  const sizes = parts.map((view) => {
    // A group can set the size of its own split and the perpendicular
    // split immediately above it. A deeper group shares this axis with
    // other groups. Asking it for the entire width would squeeze them.
    const group = dock.groups.find((item) => {
      const leaf = item.element.closest('.dv-view')
      return leaf === view || leaf?.parentElement?.closest('.dv-view') === view
    })
    return { group, size: view.getBoundingClientRect()[axis] }
  })
  const total = sizes.reduce((sum, item) => sum + item.size, 0)
  const weights = parts.map((view) => (saved ? (saved.get(view) ?? 0) : 1))
  // A changed layout may contain a view that did not belong to this split.
  if (weights.some((weight) => !weight)) return
  const sum = weights.reduce((a, b) => a + b, 0)
  // Round the boundaries so the widths or heights still add up to the total.
  let offset = 0
  const targets = weights.map((weight) => {
    const start = Math.round((offset * total) / sum)
    offset += weight
    return Math.round((offset * total) / sum) - start
  })
  if (sizes.some(({ group }) => !group)) {
    const dividers = split.querySelectorAll(
      ':scope > .dv-sash-container > .dv-sash',
    )
    // Each divider changes the starting size of the next view.
    for (let i = 0; i < parts.length - 1; i++) {
      const handle = dividers[start + i]
      const delta = targets[i]! - parts[i]!.getBoundingClientRect()[axis]
      if (handle && delta) moveDivider(handle, axis, delta)
    }
    return
  }
  // Dockview takes space from the last view first. Size a whole split in
  // order, leaving the rest for its last view. For just one divider, free
  // the space first so that the other siblings keep their sizes.
  const sizeView = (index: number) => {
    const target = targets[index]!
    if (parts[index]!.getBoundingClientRect()[axis] !== target)
      sizes[index]!.group?.api.setSize({ [axis]: target })
  }
  if (divider) {
    const shrink = sizes[0]!.size > targets[0]! ? 0 : 1
    sizeView(shrink)
    sizeView(1 - shrink)
  } else {
    for (let i = 0; i < parts.length - 1; i++) sizeView(i)
  }
}

export function resetGroupSizes(dock: DockviewApi, divider?: Element) {
  if (divider) {
    const split = divider.closest('.dv-split-view-container')
    if (split) resizeSplit(dock, split, { divider })
    return
  }
  if (dock.hasMaximizedGroup()) dock.exitMaximizedGroup()
  const grid = dock.activeGroup?.element.closest('.dv-grid-view')
  for (const split of grid?.querySelectorAll('.dv-split-view-container') ?? [])
    resizeSplit(dock, split)
}
