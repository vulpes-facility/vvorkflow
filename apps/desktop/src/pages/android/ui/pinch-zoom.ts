import { useEffect, type RefObject } from 'react'

/**
 * The pinch of the Android terminals and text views
 * (docs/architecture/android.md, "Text size"), as Termux takes it: its view
 * multiplies the scales of the gesture, and each time the product passes
 * 1.1 or goes under 0.9 it takes one step of the font size and starts again
 * from 1 (`TerminalView`, `TermuxTerminalViewClient.onScale`).
 */

/** The change of the distance of the fingers that takes one step. */
const PINCH_STEP = 0.1

/**
 * The zoom step of a pinch whose fingers went from `from` to `to` pixels
 * apart since its last step: in, out, or none yet.
 */
export function pinchStep(from: number, to: number): 1 | -1 | undefined {
  if (!(from > 0)) return
  if (to > from * (1 + PINCH_STEP)) return 1
  if (to < from * (1 - PINCH_STEP)) return -1
}

/**
 * Zooms the view in `element` with a pinch of two fingers. From the second
 * finger until the last one lifts, no other listener gets a move of the
 * fingers, and the browser does not scroll for them. So the pinch does not
 * scroll the view, and in a terminal it does not reach the program as arrow
 * keys or as wheel reports, as a scroll of xterm.js can. The fingers that
 * touch and lift still reach the view, such as xterm.js, which tracks each
 * touch from its start to its end.
 */
export function pinchZoom(
  element: HTMLElement,
  zoom: (step: 1 | -1) => void,
  signal: AbortSignal,
) {
  let pinching = false
  let from = 0
  const fingers = (event: TouchEvent) =>
    Array.from(event.touches).filter((touch) =>
      element.contains(touch.target as Node),
    )
  const apart = ([first, second]: Touch[]) =>
    Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY)
  // A finger that touches or lifts starts the count again from the two
  // fingers that then touch.
  const count = (event: TouchEvent) => {
    const touches = fingers(event)
    if (touches.length >= 2) {
      pinching = true
      from = apart(touches)
    } else if (touches.length === 0) pinching = false
  }
  const listen = (
    type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
    listener: (event: TouchEvent) => void,
  ) =>
    element.addEventListener(type, listener, {
      capture: true,
      passive: false,
      signal,
    })
  listen('touchstart', count)
  listen('touchend', count)
  listen('touchcancel', count)
  listen('touchmove', (event) => {
    if (!pinching) return
    event.stopPropagation()
    if (event.cancelable) event.preventDefault()
    const touches = fingers(event)
    if (touches.length < 2) return
    const to = apart(touches)
    const step = pinchStep(from, to)
    if (!step) return
    from = to
    zoom(step)
  })
}

/** Zooms the view in `element` with a pinch while it shows. */
export function usePinchZoom(
  element: RefObject<HTMLElement | null>,
  zoom: (step: 1 | -1) => void,
) {
  useEffect(() => {
    const target = element.current
    if (!target) return
    const pinch = new AbortController()
    pinchZoom(target, zoom, pinch.signal)
    return () => pinch.abort()
  }, [element, zoom])
}
