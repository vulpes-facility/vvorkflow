import { EditorView } from '@codemirror/view'

/**
 * Keeps the place of the text of an editor when its text size or its height
 * changes (docs/architecture/android.md, "Text size"). CodeMirror keeps the
 * line at the top in its place when the heights of the lines change; while
 * the editor has the focus, this also keeps the caret in view.
 */
export function textPlace() {
  let size = ''
  const extension = EditorView.updateListener.of(
    ({ view, state, geometryChanged }) => {
      if (!geometryChanged) return
      // Only a new line height or a new height of the editor, not the
      // heights that the editor measures as it scrolls.
      const now = `${view.defaultLineHeight}:${view.scrollDOM.clientHeight}`
      if (now === size) return
      const first = size === ''
      size = now
      if (first || !view.hasFocus) return
      const { head } = state.selection.main
      queueMicrotask(() => {
        if (view.dom.isConnected)
          view.dispatch({
            effects: EditorView.scrollIntoView(head, { y: 'nearest' }),
          })
      })
    },
  )
  /** Measures the lines again after a new font size. */
  const refit = (view: EditorView) => view.requestMeasure()
  return { extension, refit }
}
