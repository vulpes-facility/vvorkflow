import { redo, selectAll, undo } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import type { EditAction } from '@/shared/api'

/**
 * Runs an edit action of the Edit menu on `target`, the element of the focus
 * before the menu opened. A code editor keeps its own history and selection,
 * which the editing commands of the document do not reach.
 */
export function runEditAction(action: EditAction, target: Element | null) {
  if (!(target instanceof HTMLElement)) return
  target.focus()
  const root = target.closest('.cm-editor')
  const view = root instanceof HTMLElement ? EditorView.findFromDOM(root) : null
  if (view && action !== 'cut' && action !== 'copy') {
    if (action === 'undo') undo(view)
    else if (action === 'redo') redo(view)
    else if (action === 'selectAll') selectAll(view)
    else
      void navigator.clipboard
        ?.readText()
        .then((text) => view.dispatch(view.state.replaceSelection(text)))
        .catch(() => {})
    return
  }
  if (action === 'paste') {
    void navigator.clipboard
      ?.readText()
      .then((text) => document.execCommand('insertText', false, text))
      .catch(() => {})
    return
  }
  document.execCommand(action)
}
