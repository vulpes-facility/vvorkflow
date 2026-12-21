import { useEffect, useLayoutEffect, useRef, useState } from 'react'

/** A part of a long list: a row that renders, or the space of the rows between. */
export type VirtualItem =
  | { kind: 'row'; index: number }
  | { kind: 'space'; key: string; height: number }

interface VirtualRowsOptions {
  /** The ids of the rows, in order. A rendered row has `data-row-id`. */
  ids: readonly string[]
  /** The kind of a row: a row that did not render yet takes the height of its kind. */
  kindOf: (index: number) => string
  /** The height of a row of a kind that did not render yet. */
  fallback: number
  /** A row that always renders, such as the tab stop of a tree. */
  keep?: number
  /** The height above and under the scroll area whose rows also render. */
  overscan?: number
}

/** The nearest ancestor that scrolls, or undefined for the window. */
function scrollParent(element: HTMLElement): HTMLElement | undefined {
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(node).overflowY)) return node
  }
}

/**
 * The rows of a long list that render: the rows in its scroll area and
 * `overscan` around it, and `keep`. The space of the other rows keeps the
 * height of the list, so the scroll bar and the place of each row stay.
 *
 * - A row reads its height after it renders, with its top margin; a row that
 *   did not render yet takes the height of the last row of its kind.
 * - The scroll area is the nearest ancestor that scrolls. Its scroll and a
 *   change of size of the list or of the content around it move the window,
 *   in steps of half the overscan, so a scroll renders again only when it
 *   can show other rows.
 * - `focus` moves the focus to a row: at once when it rendered, else after
 *   the render that renders it, such as the render that makes it `keep`. The
 *   focus scrolls the row into view.
 */
export function useVirtualRows({
  ids,
  kindOf,
  fallback,
  keep,
  overscan = 480,
}: VirtualRowsOptions): {
  /** The ref of the list, whose children are the rows and the spaces. */
  ref: (element: HTMLElement | null) => void
  items: VirtualItem[]
  focus: (id: string) => void
} {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const pendingFocus = useRef<string>(undefined)
  const rowOf = (id: string) =>
    [...(element?.children ?? [])].find(
      (child): child is HTMLElement =>
        child instanceof HTMLElement && child.dataset.rowId === id,
    )
  const focus = (id: string) => {
    const row = rowOf(id)
    if (row) row.focus()
    else pendingFocus.current = id
  }
  useEffect(() => {
    const id = pendingFocus.current
    const row = id === undefined ? undefined : rowOf(id)
    if (!row) return
    pendingFocus.current = undefined
    row.focus()
  })
  const [view, setView] = useState({ top: 0, bottom: overscan })
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  )

  useEffect(() => {
    if (!element) return
    const scroller = scrollParent(element)
    const step = Math.max(1, Math.floor(overscan / 2))
    let frame = 0
    const update = () => {
      frame = 0
      const box = element.getBoundingClientRect()
      const area = scroller?.getBoundingClientRect() ?? {
        top: 0,
        bottom: window.innerHeight,
      }
      const top = Math.floor((area.top - box.top) / step) * step
      const bottom = Math.ceil((area.bottom - box.top) / step) * step
      setView((last) =>
        last.top === top && last.bottom === bottom ? last : { top, bottom },
      )
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    update()
    const target = scroller ?? window
    target.addEventListener('scroll', schedule, { passive: true })
    const sizes = new ResizeObserver(schedule)
    sizes.observe(element)
    if (element.parentElement) sizes.observe(element.parentElement)
    if (scroller) sizes.observe(scroller)
    return () => {
      cancelAnimationFrame(frame)
      target.removeEventListener('scroll', schedule)
      sizes.disconnect()
    }
  }, [element, overscan])

  // A size watch reads the height of each row that renders, before the
  // frame paints, and again when it changes.
  const rowSizes = useRef<ResizeObserver>(undefined)
  useEffect(() => {
    if (!element) return
    const sizes = new ResizeObserver((entries) => {
      const found = new Map<string, number>()
      for (const { target } of entries) {
        const row = target as HTMLElement
        // A row that does not render any more keeps its last height.
        if (!row.isConnected) {
          sizes.unobserve(row)
          continue
        }
        found.set(
          row.dataset.rowId!,
          row.getBoundingClientRect().height +
            parseFloat(getComputedStyle(row).marginTop),
        )
      }
      setHeights((last) => {
        let next: Map<string, number> | undefined
        for (const [id, height] of found) {
          if (Math.abs((last.get(id) ?? -1) - height) < 0.5) continue
          if (!next) next = new Map(last)
          next.set(id, height)
        }
        return next ?? last
      })
    })
    rowSizes.current = sizes
    return () => {
      sizes.disconnect()
      rowSizes.current = undefined
    }
  }, [element])
  useLayoutEffect(() => {
    if (!element) return
    for (const row of element.querySelectorAll(':scope > [data-row-id]'))
      rowSizes.current?.observe(row)
  })

  const count = ids.length
  const offsets = new Float64Array(count + 1)
  const byKind = new Map<string, number>()
  for (const [index, id] of ids.entries()) {
    const kind = kindOf(index)
    const measured = heights.get(id)
    if (measured !== undefined) byKind.set(kind, measured)
  }
  for (const [index, id] of ids.entries()) {
    const height = heights.get(id) ?? byKind.get(kindOf(index)) ?? fallback
    offsets[index + 1] = offsets[index]! + height
  }
  let start = 0
  while (start < count && offsets[start + 1]! <= view.top - overscan) start++
  let end = start
  while (end < count && offsets[end]! < view.bottom + overscan) end++

  const ranges: [number, number][] = [[start, end]]
  if (
    keep !== undefined &&
    keep >= 0 &&
    keep < count &&
    (keep < start || keep >= end)
  )
    ranges.push([keep, keep + 1])
  ranges.sort((a, b) => a[0] - b[0])
  const items: VirtualItem[] = []
  let at = 0
  const space = (to: number) => {
    if (to > at)
      items.push({
        kind: 'space',
        key: `space-${at}`,
        height: offsets[to]! - offsets[at]!,
      })
  }
  for (const [from, to] of ranges) {
    space(from)
    for (let index = from; index < to; index++)
      items.push({ kind: 'row', index })
    at = to
  }
  space(count)
  return { ref: setElement, items, focus }
}
