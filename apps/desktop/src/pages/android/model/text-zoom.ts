import {
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react'
import { readPixelToken } from '@/shared/lib'
import { textSize, zoomText, type ZoomStep } from '@/shared/text-size'
import { saveZoom, savedZoom, type ZoomKey } from '../api/text-zoom'

/**
 * The zooms of this device (docs/architecture/android.md, "Text size"): the
 * steps of one pixel of the desktop zoom from the default font size of a
 * view. Each view that shows a zoom follows each change of it, and the
 * device keeps it for the views that open later and after a restart.
 */
const current = new Map<ZoomKey, number>()
const listeners = new Map<ZoomKey, Set<() => void>>()

/** The steps of a zoom, as the device keeps them. */
export function zoomSteps(key: ZoomKey) {
  let steps = current.get(key)
  if (steps === undefined) {
    steps = savedZoom(key)
    current.set(key, steps)
  }
  return steps
}

/** Takes `step` in a view with the font size `base`, and saves the zoom. */
export function zoomView(key: ZoomKey, base: number, step: ZoomStep) {
  const steps = zoomText(base, zoomSteps(key), step)
  if (steps === zoomSteps(key)) return
  current.set(key, steps)
  saveZoom(key, steps)
  for (const listener of listeners.get(key) ?? []) listener()
}

/** Calls `listener` after each change of a zoom. */
export function watchZoom(key: ZoomKey, listener: () => void) {
  const set = listeners.get(key) ?? new Set()
  listeners.set(key, set)
  set.add(listener)
  return () => {
    set.delete(listener)
  }
}

/** The font size of a view with the font size `base`, and its zoom. */
export function useTextZoom(key: ZoomKey, base: number) {
  const subscribe = useCallback(
    (listener: () => void) => watchZoom(key, listener),
    [key],
  )
  const steps = useSyncExternalStore(subscribe, () => zoomSteps(key))
  const zoom = useCallback(
    (step: ZoomStep) => zoomView(key, base, step),
    [key, base],
  )
  return { fontSize: textSize(base, steps), zoom }
}

/**
 * The zoom of the text of the files: the editor, the diff and the Markdown
 * preview, which show the large text of the theme with no zoom.
 */
export function useFileTextZoom() {
  const [base] = useState(() => readPixelToken('--vv-text-lg', 16))
  const [leading] = useState(() => readPixelToken('--vv-leading-lg', 24) / base)
  const { fontSize, zoom } = useTextZoom('vvorkflow.text.zoom', base)
  // One object for each size, so that a view measures again only on a change.
  // The line height is a ratio, so that it grows with the font size.
  const editor = useMemo(
    () =>
      ({
        '--vv-editor-font-size': `${fontSize}px`,
        '--vv-editor-line-height': String(leading),
      }) as CSSProperties,
    [fontSize, leading],
  )
  return {
    fontSize,
    zoom,
    /** The scale of the type of the Markdown preview, whose headings have own sizes. */
    scale: fontSize / base,
    /** The font of the editor and the diff, in the variables of its theme. */
    editor,
  }
}
