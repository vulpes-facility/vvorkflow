import type { EditorView } from '@codemirror/view'

/**
 * The text of an editor for a save, with the syllable of an open IME
 * composition (docs/architecture/android.md, "Workspaces and files").
 *
 * The IME commits the composition when the editor loses the focus, and
 * CodeMirror applies the commit at the next frame of the window on Android
 * (in a microtask elsewhere), so the text comes after that frame. A save
 * button that takes the focus ends the composition before its click, and
 * this function ends one that is still open.
 */
export async function composedText(view: EditorView): Promise<string> {
  if (view.compositionStarted) view.contentDOM.blur()
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  return view.state.sliceDoc()
}
