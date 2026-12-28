import {
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react'
import { readPixelToken } from '@/shared/lib'
import {
  defaultTerminalFontSize,
  textSize,
  zoomText,
  type ZoomStep,
} from '@/shared/text-size'
import { usePorts, type SettingsStore } from './ports'

type ZoomKey = 'terminalZoom' | 'textZoom'

/** Read each step from the store, even for several pinch steps in one frame. */
export function zoomView(
  settings: SettingsStore,
  key: ZoomKey,
  base: number,
  step: ZoomStep,
) {
  const size = textSize(base, settings.snapshot()[key])
  settings.update({ [key]: zoomText(base, size - base, step) })
}

function useTextZoom(key: ZoomKey, base: number) {
  const { settings } = usePorts()
  const steps = useSyncExternalStore(
    settings.subscribe,
    () => settings.snapshot()[key],
  )
  const zoom = useCallback(
    (step: ZoomStep) => zoomView(settings, key, base, step),
    [settings, key, base],
  )
  return { fontSize: textSize(base, steps), zoom }
}

export function useTerminalTextZoom() {
  const [base] = useState(defaultTerminalFontSize)
  return useTextZoom('terminalZoom', base)
}

/**
 * The zoom of the text of the files: the editor, the diff and the Markdown
 * preview, which show the large text of the theme with no zoom.
 */
export function useFileTextZoom() {
  const [base] = useState(() => readPixelToken('--vv-text-lg', 16))
  const [leading] = useState(() => readPixelToken('--vv-leading-lg', 24) / base)
  const { fontSize, zoom } = useTextZoom('textZoom', base)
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
