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
