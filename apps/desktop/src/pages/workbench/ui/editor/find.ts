import { openSearchPanel } from '@codemirror/search'
import { EditorView } from '@codemirror/view'

/**
 * Opens the search of the text editor of the active tab, as `mod+F` in it
 * does.
 *
 * @returns Whether the active tab has a text editor.
 */
export function findInActiveEditor(): boolean {
  const element = document.querySelector('.dv-active-group .cm-editor')
  const view =
    element instanceof HTMLElement ? EditorView.findFromDOM(element) : null
  if (!view) return false
  openSearchPanel(view)
  return true
}
