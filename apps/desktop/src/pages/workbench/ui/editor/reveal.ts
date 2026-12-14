import { EditorView } from '@codemirror/view'

/** A match to select in a file, such as a match of the search. */
export interface Reveal {
  /** The line, from 1. */
  line: number
  /** The column of the match in the line, from 0, in UTF-16 code units. */
  column: number
  length: number
  /** A new value for each request, so that the same match shows again. */
  at: number
}

/**
 * Selects a match, scrolls it to the middle of the view, and gives the view
 * the focus. A line or a column past the end stops at the end.
 */
export function revealMatch(
  view: EditorView,
  { line, column, length }: Reveal,
) {
  const { doc } = view.state
  const target = doc.line(Math.min(Math.max(line, 1), doc.lines))
  const from = Math.min(target.from + column, target.to)
  const to = Math.min(from + length, doc.length)
  view.dispatch({
    selection: { anchor: from, head: to },
    effects: EditorView.scrollIntoView(from, { y: 'center' }),
  })
  view.focus()
}
