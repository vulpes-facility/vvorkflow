import { EditorView } from '@codemirror/view'

/**
 * The main editor of a tab: the editor of a text file, or the editable side
 * of a diff. The tab gives its content the focus (`data-tab-focus`).
 */
export function mainEditor(tab: HTMLElement) {
  const content = tab.querySelector(
    '.cm-content[data-tab-focus]:not([hidden] *)',
  )
  return content instanceof HTMLElement ? EditorView.findFromDOM(content) : null
}

/**
 * The selected text of the editor with the focus, or else of the main editor
 * of the tab: the side of a diff that the user is in comes first.
 */
export function selectedText(tab: HTMLElement | undefined) {
  const focused = document.activeElement?.closest<HTMLElement>('.cm-editor')
  const view =
    (focused && EditorView.findFromDOM(focused)) || (tab && mainEditor(tab))
  if (!view) return ''
  const { from, to } = view.state.selection.main
  return view.state.sliceDoc(from, to)
}
