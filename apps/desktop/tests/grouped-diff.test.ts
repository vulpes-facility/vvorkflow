import { Chunk, unifiedMergeView, type Change } from '@codemirror/merge'
import { EditorState, Text } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import {
  diffConfig,
  groupedDiff,
  removedLines,
  unifiedDiffOptions,
} from '../src/shared/editor'
import { MAX_HUNK } from '../src/shared/editor/grouped-diff'

/**
 * The changes of `a` and `b`, after a check that they are a diff of them:
 * in order, apart, and with the same text between them on both sides.
 */
function checked(a: string, b: string): readonly Change[] {
  const changes = groupedDiff(a, b)
  let [atA, atB] = [0, 0]
  for (const change of changes) {
    expect(change.fromA).toBeGreaterThanOrEqual(atA)
    expect(change.fromB).toBeGreaterThanOrEqual(atB)
    expect(change.fromA - atA).toBe(change.fromB - atB)
    expect(a.slice(atA, change.fromA)).toBe(b.slice(atB, change.fromB))
    expect(change.toA > change.fromA || change.toB > change.fromB).toBe(true)
    ;[atA, atB] = [change.toA, change.toB]
  }
  expect(a.slice(atA)).toBe(b.slice(atB))
  return changes
}

/** The changes as `[fromA, toA, fromB, toB]`, for a short expectation. */
const ranges = (changes: readonly Change[]) =>
  changes.map(({ fromA, toA, fromB, toB }) => [fromA, toA, fromB, toB])

// 9,900 numbered lines of 97 characters; `changed` picks the lines with a
// new text.
const numbered = (changed: (line: number) => boolean) =>
  Array.from(
    { length: 9_900 },
    (_, line) =>
      String(line).padStart(5, '0') +
      ' ' +
      (changed(line) ? 'B' : 'A').repeat(91) +
      '\n',
  ).join('')

/** A random number from 0 to `below`, from a fixed seed. */
function random(seed: number) {
  let state = seed
  return (below: number) => {
    state = (state * 1_103_515_245 + 12_345) & 0x7fffffff
    return state % below
  }
}

describe('the grouped diff', () => {
  it('finds no change in identical files', () => {
    expect(checked('', '')).toEqual([])
    expect(checked('a\nb\n', 'a\nb\n')).toEqual([])
  })

  it('adds and deletes whole lines', () => {
    expect(ranges(checked('a\nc\n', 'a\nb\nc\n'))).toEqual([[2, 2, 2, 4]])
    expect(ranges(checked('a\nb\nc\n', 'a\nc\n'))).toEqual([[2, 4, 2, 2]])
    expect(ranges(checked('', 'a\nb\n'))).toEqual([[0, 0, 0, 4]])
    expect(ranges(checked('a\nb\n', ''))).toEqual([[0, 4, 0, 0]])
    // The last line has no line break.
    expect(ranges(checked('x\ny', 'x'))).toEqual([[1, 3, 1, 1]])
  })

  it('diffs the characters inside a changed line, also with CRLF', () => {
    expect(ranges(checked('a\nbxc\nd\n', 'a\nbyc\nd\n'))).toEqual([
      [3, 4, 3, 4],
    ])
    const crlf = checked('a\r\nold\r\nc\r\n', 'a\r\nnew\r\nc\r\n')
    expect(ranges(crlf)).toEqual([[3, 6, 3, 6]])
    // A line that only changes its line break.
    expect(ranges(checked('a\r\nb\r\n', 'a\nb\r\n'))).toEqual([[1, 2, 1, 1]])
  })

  it('makes a small chunk of each change of a large file', () => {
    const before = numbered(() => false)
    const after = numbered((line) => line % 70 === 40)
    expect(checked(before, after)).toHaveLength(141)
    const chunks = Chunk.build(
      Text.of(before.split('\n')),
      Text.of(after.split('\n')),
      diffConfig,
    )
    expect(chunks).toHaveLength(141)
    const state = EditorState.create({
      doc: after,
      extensions: unifiedMergeView({ original: before, ...unifiedDiffOptions }),
    })
    expect(removedLines(state)).toBe(141)
  })

  it('takes a replace of 20,000 lines with no line in common as one change of whole lines', () => {
    const a = Array.from({ length: 20_000 }, (_, i) => `old ${i}\n`).join('')
    const b = Array.from({ length: 20_000 }, (_, i) => `new ${i}\n`).join('')
    const started = performance.now()
    expect(ranges(checked(a, b))).toEqual([[0, a.length, 0, b.length]])
    expect(performance.now() - started).toBeLessThan(2_000)
  })

  it('takes a hunk over its bound as one change of whole lines', () => {
    const long = (mark: string) =>
      Array.from({ length: 200 }, () => mark.repeat(100) + '\n').join('')
    const a = `keep\n${long('a')}end\n`
    const b = `keep\n${long('b')}end\n`
    expect(long('a').length).toBeGreaterThan(MAX_HUNK)
    expect(ranges(checked(a, b))).toEqual([
      [5, 5 + long('a').length, 5, 5 + long('b').length],
    ])
  })

  it('is a diff of random edits of random lines', () => {
    const next = random(7)
    for (let round = 0; round < 200; round++) {
      const a = Array.from({ length: next(40) }, () => `${next(6)}\n`)
      const b = [...a]
      for (let edit = next(8); edit > 0; edit--) {
        const at = next(b.length + 1)
        if (next(2)) b.splice(at, 1)
        else b.splice(at, 0, `${next(6)}${next(3) ? '' : 'x'}\n`)
      }
      checked(a.join(''), b.join(''))
    }
  })
})
