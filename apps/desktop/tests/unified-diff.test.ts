import { Chunk, unifiedMergeView } from '@codemirror/merge'
import { EditorState, Text } from '@codemirror/state'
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

// 9,900 numbered lines of 97 characters; `changed` picks the lines with a
// new text.
const numbered = (changed: (line: number) => boolean) =>
  Text.of([
    ...Array.from(
      { length: 9_900 },
      (_, line) =>
        String(line).padStart(5, '0') +
        ' ' +
        (changed(line) ? 'B' : 'A').repeat(91),
    ),
    '',
  ])

it('removes only the changed lines of a large range with sparse changes', () => {
  // With its scan limit of 500, the diff of @codemirror/merge alone gives up
  // on a range that it cannot split when the shorter side has more than
  // 16,000 characters, and changes the whole range. So one change in 70
  // lines makes one chunk of nearly all of them, and the chunk says it is
  // precise.
  const before = numbered(() => false)
  const after = numbered((line) => line % 70 === 40)
  const chunks = Chunk.build(before, after, { scanLimit: 500 })
  expect(chunks).toHaveLength(1)
  expect(chunks[0]!.precise).toBe(true)
  expect(before.lineAt(chunks[0]!.fromA).number).toBe(41)
  expect(before.lineAt(chunks[0]!.endA).number).toBe(9_841)
  // The views take the grouped diff, which removes only the changed lines.
  expect(removed(before.toString(), after.toString())).toBe(141)
  // One change alone makes a chunk of its line.
  const one = numbered((line) => line === 4_950)
  expect(removed(before.toString(), one.toString())).toBe(1)
})
