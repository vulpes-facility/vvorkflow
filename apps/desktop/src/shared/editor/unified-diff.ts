import { getChunks, getOriginalDoc } from '@codemirror/merge'
import type { EditorState } from '@codemirror/state'

/**
 * The options of `unifiedMergeView` for a read-only unified diff, on the
 * desktop and on Android: no merge controls, the change gutter, the changed
 * text, and unchanged lines far from a change in a collapsed region.
 */
export const unifiedDiffOptions = {
  mergeControls: false,
  gutter: true,
  highlightChanges: true,
  collapseUnchanged: { margin: 3, minSize: 4 },
} as const

/**
 * The lines of the original text in the deleted chunks of a unified diff.
 * The view draws each of these lines, also out of sight, so their number
 * sets the memory that the view uses.
 */
export function removedLines(state: EditorState): number {
  const original = getOriginalDoc(state)
  let lines = 0
  for (const chunk of getChunks(state)?.chunks ?? [])
    if (chunk.toA > chunk.fromA)
      lines +=
        original.lineAt(chunk.endA).number -
        original.lineAt(chunk.fromA).number +
        1
  return lines
}
