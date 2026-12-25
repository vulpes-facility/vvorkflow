import { EditorView } from '@codemirror/view'
import { caretGuard } from '../model/settle'

/**
 * The size of an editor for the place of its caret: only its line height and
 * its height, not the heights that it measures as it scrolls.
 */
function sizeOf(view: EditorView) {
  return `${view.defaultLineHeight}:${view.scrollDOM.clientHeight}`
}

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
  const caret = caretGuard(requestAnimationFrame)
  let snapshot: ReturnType<EditorView['scrollSnapshot']> | undefined
  const caretRead = {}
  const check = (view: EditorView) =>
    view.requestMeasure({
      key: caretRead,
      read: (view) => {
        const at = view.coordsAtPos(view.state.selection.main.head)
        const frame = view.scrollDOM.getBoundingClientRect()
        const shown = !!at && at.bottom > frame.top && at.top < frame.bottom
        return { shown, size: sizeOf(view) }
      },
      write: ({ shown, size }) => caret.checked(shown, size),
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
      if (
        update.geometryChanged &&
        caret.sized(sizeOf(view)) &&
        !state.readOnly &&
        view.hasFocus &&
        caret.shown
      ) {
        const { head } = state.selection.main
        queueMicrotask(() => {
          if (view.dom.isConnected)
            view.dispatch({
              effects: EditorView.scrollIntoView(head, { y: 'nearest' }),
            })
        })
        return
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
