import { useEffect, type RefObject } from 'react'
import { listenToPinch } from '@/shared/lib'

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
 * The zoom step of a pinch whose fingers are `scale` times as far apart as at
 * its last step: in, out, or none yet.
 */
export function pinchStep(scale: number): 1 | -1 | undefined {
  if (scale > 1 + PINCH_STEP) return 1
  if (scale < 1 - PINCH_STEP) return -1
}

/**
 * Zooms the view in `element` with a pinch of two fingers. The pinch does not
 * scroll the view, and in a terminal it does not reach the program as arrow
 * keys or as wheel reports, as a scroll of xterm.js can. The fingers that
 * touch and lift still reach xterm.js, which tracks each touch from its start
 * to its end.
 */
export function pinchZoom(
  element: HTMLElement,
  zoom: (step: 1 | -1) => void,
  signal: AbortSignal,
) {
  const change = (scale: number) => {
    const step = pinchStep(scale)
    if (step) zoom(step)
    return step !== undefined
  }
  listenToPinch(element, change, signal)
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
