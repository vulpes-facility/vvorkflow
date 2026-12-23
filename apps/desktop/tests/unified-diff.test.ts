import { unifiedMergeView } from '@codemirror/merge'
import { EditorState } from '@codemirror/state'
import { expect, it } from 'vitest'
import { removedLines, unifiedDiffOptions } from '../src/shared/editor'

const removed = (original: string, current: string) =>
  removedLines(
    EditorState.create({
      doc: current,
      extensions: unifiedMergeView({ original, ...unifiedDiffOptions }),
    }),
  )

it('counts the lines of the original in the deleted chunks', () => {
  expect(removed('a\nb\nc\n', 'a\nb\nc\n')).toBe(0)
  // An added line deletes nothing.
  expect(removed('a\nc\n', 'a\nb\nc\n')).toBe(0)
  expect(removed('a\nb\nc\nd\n', 'a\nd\n')).toBe(2)
  // A changed line is deleted, and its new text added.
  expect(removed('a\nb\nc\nd\ne\nf\n', 'a\nB\nc\nd\nE\nf\n')).toBe(2)
})

it('counts a chunk that the diff makes of a large range with sparse changes', () => {
  // With its scan limit of 500, the diff of @codemirror/merge gives up on a
  // range with more than 16,000 characters between the first and the last
  // change, so one change in 70 lines makes one chunk of nearly all of them.
  const line = '{"event":"tick","retries":3,"source":"scheduler-main"}'
  const text = (changed: boolean) =>
    Array.from({ length: 1_000 }, (_, index) =>
      changed && index % 70 === 35 ? line.replace('3', '5') : line,
    ).join('\n')
  expect(removed(text(false), text(true))).toBe(911)
})
