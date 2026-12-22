import { EditorView } from '@codemirror/view'

/**
 * The main editor of a tab: the editor of a text file, or the editable side
 * of a diff. The tab gives its content the focus (`data-tab-focus`).
 */
export function mainEditor(tab: HTMLElement) {
  const content = tab.querySelector('.cm-content[data-tab-focus]')
  return content instanceof HTMLElement ? EditorView.findFromDOM(content) : null
}
