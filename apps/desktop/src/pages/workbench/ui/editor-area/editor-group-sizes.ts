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
function equalize(dock: DockviewApi, split: Element, divider?: Element) {
  const axis = split.classList.contains('dv-horizontal') ? 'width' : 'height'
  const views = Array.from(
    split.querySelectorAll(':scope > .dv-view-container > .dv-view'),
  )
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
  const share = total / sizes.length
  const targetAt = (index: number) =>
    Math.round((index + 1) * share) - Math.round(index * share)
  if (sizes.some(({ group }) => !group)) {
    const dividers = split.querySelectorAll(
      ':scope > .dv-sash-container > .dv-sash',
    )
    // Each divider changes the starting size of the next view.
    for (let i = 0; i < parts.length - 1; i++) {
      const handle = dividers[start + i]
      const delta = targetAt(i) - parts[i]!.getBoundingClientRect()[axis]
      if (handle && delta) moveDivider(handle, axis, delta)
    }
    return
  }
  const changes = sizes.map(({ group, size }, index) => {
    const target = targetAt(index)
    return { group, target, delta: target - size }
  })
  // Free the space before asking another group to grow. This also leaves
  // other siblings at their old sizes when only one divider resets.
  for (const { group, target, delta } of changes.sort(
    (a, b) => a.delta - b.delta,
  )) {
    if (delta) group?.api.setSize({ [axis]: target })
  }
}

export function resetGroupSizes(dock: DockviewApi, divider?: Element) {
  if (divider) {
    const split = divider.closest('.dv-split-view-container')
    if (split) equalize(dock, split, divider)
    return
  }
  if (dock.hasMaximizedGroup()) dock.exitMaximizedGroup()
  const grid = dock.activeGroup?.element.closest('.dv-grid-view')
  for (const split of grid?.querySelectorAll('.dv-split-view-container') ?? [])
    equalize(dock, split)
}
