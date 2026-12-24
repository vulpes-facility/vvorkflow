/**
 * The tab `step` places from the active tab in the order of the tab strip,
 * for Next tab (`1`) and Previous tab (`-1`). The order wraps: after the last
 * tab comes the first, and before the first the last, as in Windows
 * Terminal. With no active tab in the strip, the move starts at its end.
 */
export function adjacentTab<T>(
  tabs: readonly T[],
  active: T | undefined,
  step: 1 | -1,
): T | undefined {
  const count = tabs.length
  if (!count) return
  const index = active === undefined ? -1 : tabs.indexOf(active)
  const from = index !== -1 ? index : step === 1 ? -1 : count
  return tabs[(from + step + count) % count]
}

/**
 * Pinned tabs (docs/architecture/workbench.md, "Tabs"): the pinned tabs of a
 * group are the start of its tab strip, and the other tabs follow them. A
 * move keeps each tab on its side, and a batch close keeps the pinned tabs.
 * `pinned` tells whether a tab is pinned.
 */
type Pinned<T> = (tab: T) => boolean

/**
 * The index that `tab` takes in the order of the tab strip for Move tab left
 * (`-1`) and Move tab right (`1`). The move stops at the ends of the strip
 * and of the pinned tabs, so the first tab does not move to the left, the
 * last tab does not move to the right, and no tab moves past a pinned tab
 * that it is not with.
 */
export function movedIndex<T>(
  tabs: readonly T[],
  tab: T,
  step: 1 | -1,
  pinned: Pinned<T> = () => false,
): number | undefined {
  const index = tabs.indexOf(tab)
  const next = index + step
  return index !== -1 &&
    next >= 0 &&
    next < tabs.length &&
    pinned(tabs[next]!) === pinned(tab)
    ? next
    : undefined
}

/**
 * The index of `tab` in its group on its side of the pinned tabs: a pinned
 * tab stays before each other tab, and another tab after each pinned tab.
 * A pin moves a tab to the end of the pinned tabs, and an unpin to the start
 * of the other tabs, and a drop keeps its place on its side.
 */
export function placedIndex<T>(
  tabs: readonly T[],
  tab: T,
  pinned: Pinned<T>,
): number {
  const index = tabs.indexOf(tab)
  const before = tabs.filter((other) => other !== tab && pinned(other)).length
  return pinned(tab) ? Math.min(index, before) : Math.max(index, before)
}

/** The tabs with the pinned tabs first, each side in its order. */
export function pinnedFirst<T>(tabs: readonly T[], pinned: Pinned<T>): T[] {
  return [...tabs.filter(pinned), ...tabs.filter((tab) => !pinned(tab))]
}

/** Which tabs of a group a batch close closes, from the tab `target`. */
export type CloseScope = 'others' | 'right' | 'saved' | 'all'

/**
 * The tabs of a group that a batch close closes: Close others, Close to the
 * right, Close saved, and Close all. None of them closes a pinned tab, and
 * Close saved closes only the tabs that `saved` accepts, so no edit and no
 * terminal goes.
 */
export function closingTabs<T>(
  scope: CloseScope,
  tabs: readonly T[],
  target: T,
  { pinned, saved }: { pinned: Pinned<T>; saved: (tab: T) => boolean },
): T[] {
  const open = (list: readonly T[]) => list.filter((tab) => !pinned(tab))
  switch (scope) {
    case 'others':
      return open(tabs).filter((tab) => tab !== target)
    case 'right':
      return open(tabs.slice(tabs.indexOf(target) + 1))
    case 'saved':
      return open(tabs).filter(saved)
    case 'all':
      return open(tabs)
  }
}
