import { EditorView } from '@codemirror/view'
import { caretGuard } from '../model/settle'

/**
 * Keeps the place of the text of an editor when its text size or its height
 * changes (docs/architecture/android.md, "Text size"). CodeMirror keeps the
 * line at the top in its place when the heights of the lines change. In an
 * editor that the user can change and that has the focus, a caret that was
 * in view before the change stays in view; a caret out of view stays there,
 * so the text does not jump. An editor that shows again after it was hidden
 * takes back the place where the user left it.
 */
export function textPlace() {
  let size = ''
  const caret = caretGuard(requestAnimationFrame)
  let snapshot: ReturnType<EditorView['scrollSnapshot']> | undefined
  const caretRead = {}
  const check = (view: EditorView) =>
    view.requestMeasure({
      key: caretRead,
      read: (view) => {
        const at = view.coordsAtPos(view.state.selection.main.head)
        const frame = view.scrollDOM.getBoundingClientRect()
        return !!at && at.bottom > frame.top && at.top < frame.bottom
      },
      write: (shown) => caret.checked(shown),
    })
  // A hidden editor has no caret on the screen, and keeps the last check.
  const settle = (view: EditorView) =>
    caret.resized(() => {
      if (view.dom.isConnected && view.scrollDOM.clientHeight) check(view)
    })
  const extension = [
    EditorView.domEventObservers({
      scroll: (_event, view) => {
        // A hidden editor loses its scroll position, not the place of the user.
        if (!view.scrollDOM.clientHeight) return
        snapshot = view.scrollSnapshot()
        check(view)
      },
    }),
    EditorView.updateListener.of((update) => {
      const { view, state } = update
      if (update.geometryChanged) {
        // Only a new line height or a new height of the editor, not the
        // heights that the editor measures as it scrolls.
        const now = `${view.defaultLineHeight}:${view.scrollDOM.clientHeight}`
        if (now !== size) {
          const first = size === ''
          size = now
          if (!first) settle(view)
          if (!first && !state.readOnly && view.hasFocus && caret.shown) {
            const { head } = state.selection.main
            queueMicrotask(() => {
              if (view.dom.isConnected)
                view.dispatch({
                  effects: EditorView.scrollIntoView(head, { y: 'nearest' }),
                })
            })
            return
          }
        }
      }
      if (!state.readOnly && (update.selectionSet || update.focusChanged))
        check(view)
    }),
  ]
  /**
   * Measures the lines again after a new font size. An editor that shows
   * again goes back to the line at its top when it was hidden.
   */
  function refit(view: EditorView, shownAgain: boolean) {
    view.requestMeasure()
    if (shownAgain && snapshot) view.dispatch({ effects: snapshot })
  }
  return { extension, refit }
}
