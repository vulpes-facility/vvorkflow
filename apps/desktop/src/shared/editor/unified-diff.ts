import { getChunks, getOriginalDoc } from '@codemirror/merge'
import type { EditorState } from '@codemirror/state'
import { diffConfig } from './grouped-diff'

/**
 * The options of `unifiedMergeView` for a read-only unified diff, on the
 * desktop and on Android: no merge controls, the change gutter, the changed
 * text, unchanged lines far from a change in a collapsed region, and the
 * grouped diff, which makes a small chunk of each change.
 */
export const unifiedDiffOptions = {
  mergeControls: false,
  gutter: true,
  highlightChanges: true,
  collapseUnchanged: { margin: 3, minSize: 4 },
  diffConfig,
} as const

/**
 * The lines of the original text in the deleted chunks of a unified diff.
 * The view draws all the lines of a deleted chunk when a part of it is in
 * sight, so their number sets the most memory that the view uses.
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
