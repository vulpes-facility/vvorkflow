import { useLayoutEffect } from 'react'
import type { Settings } from './settings'

/**
 * Sets the font tokens of the editors and the terminals from the settings
 * of the window, over the defaults of the design tokens, and takes them away
 * when the window unmounts. A setting with no value keeps the default.
 */
export function useFontTokens(settings: Settings | undefined) {
  const {
    editorFontFamily,
    editorFontSize,
    editorLineHeight,
    terminalFontFamily,
    terminalFontSize,
    terminalLineHeight,
  } = settings ?? {}
  useLayoutEffect(() => {
    const style = document.documentElement.style
    const values = {
      '--vv-editor-font-family':
        editorFontFamily && editorFontFamily + ', var(--vv-font-mono)',
      '--vv-terminal-font-family':
        terminalFontFamily && terminalFontFamily + ', var(--vv-font-mono)',
      '--vv-editor-font-size': editorFontSize && editorFontSize + 'px',
      '--vv-terminal-font-size': terminalFontSize && terminalFontSize + 'px',
      '--vv-editor-line-height': editorLineHeight,
      '--vv-terminal-line-height': terminalLineHeight,
    }
    for (const [token, value] of Object.entries(values)) {
      if (value != null && value !== '') style.setProperty(token, String(value))
    }
    return () => {
      for (const token of Object.keys(values)) style.removeProperty(token)
    }
  }, [
    editorFontFamily,
    editorFontSize,
    editorLineHeight,
    terminalFontFamily,
    terminalFontSize,
    terminalLineHeight,
  ])
}
