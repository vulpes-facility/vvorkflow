import { Chunk, unifiedMergeView, type Change } from '@codemirror/merge'
import { EditorState, Text } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import {
  diffConfig,
  groupedDiff,
  removedLines,
  unifiedDiffOptions,
} from '../src/shared/editor'
import {
  MAX_HUNK,
  MAX_LINE_WORK,
  type LineWork,
} from '../src/shared/editor/grouped-diff'

/**
 * The changes of `a` and `b`, with the steps of `work`, after a check that
 * they are a diff of them: in order, apart, and with the same text between
 * them on both sides.
 */
function checked(a: string, b: string, work?: LineWork): readonly Change[] {
  const changes = groupedDiff(a, b, work)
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

/** A count of the steps of the diff of lines, and the steps that it took. */
function counted() {
  const work = { left: MAX_LINE_WORK }
  return { work, spent: () => MAX_LINE_WORK - work.left }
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
    // The diff of the package gives an empty change here, which goes.
    checked('00000100', '101011')
    checked('00000100', '101011', { left: 0 })
  })

  it('makes a small chunk of each change of a large file', () => {
    const before = numbered(() => false)
    const after = numbered((line) => line % 70 === 40)
    const { work, spent } = counted()
    expect(checked(before, after, work)).toHaveLength(141)
    expect(spent()).toBeLessThan(MAX_LINE_WORK / 20)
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
    const { work, spent } = counted()
    expect(ranges(checked(a, b, work))).toEqual([[0, a.length, 0, b.length]])
    expect(spent()).toBeLessThan(MAX_LINE_WORK / 4)
  })

  it('stops the diff of lines after its steps, and still makes a diff', () => {
    // At each level of the patience diff, only one line comes once on each
    // side, so each level reads nearly all the lines again: 10,000 levels of
    // up to 40,000 lines with no limit.
    const levels = 10_000
    const a = [
      ...Array.from({ length: levels - 1 }, (_, i) => `${i + 1}\n${i}\n`),
      `X\n${levels - 1}\n`,
    ].join('')
    const b = Array.from({ length: levels }, (_, i) => `y${i}\n${i}\n`).join('')
    const { work, spent } = counted()
    checked(a, b, work)
    // The last step can pass the limit by at most the lines of one part.
    expect(spent()).toBeGreaterThanOrEqual(MAX_LINE_WORK)
    expect(spent()).toBeLessThanOrEqual(MAX_LINE_WORK + 4 * levels)
  })

  it('stops the diff of Myers after the steps too', () => {
    // 5,000 random lines of three texts on each side: no line comes once, and
    // the diff of Myers needs its 1,000 edits.
    const next = random(11)
    const text = () =>
      Array.from({ length: 5_000 }, () => `${next(3)}\n`).join('')
    const [a, b] = [text(), text()]
    const work = { left: 30_000 }
    checked(a, b, work)
    // The patience diff reads the 10,000 lines, and the diff of Myers stops
    // at the end of the steps, after at most one snake of 5,000 lines.
    expect(work.left).toBeLessThanOrEqual(0)
    expect(work.left).toBeGreaterThanOrEqual(-5_000)
  })

  it('splits a range at many anchors', () => {
    // 150,000 lines that come once on each side, between two changed ends:
    // one part between each two anchors.
    const kept = Array.from(
      { length: 150_000 },
      (_, i) => i.toString(36) + '\n',
    ).join('')
    const [a, b] = [`old\n${kept}endA\n`, `new\n${kept}endB\n`]
    for (const work of [undefined, { left: 1 }]) {
      const changes = checked(a, b, work)
      expect(
        changes.every(({ toA, fromA }) => toA <= 4 || fromA >= 4 + kept.length),
      ).toBe(true)
    }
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
      // Also when the steps end at any point of the diff.
      checked(a.join(''), b.join(''), { left: next(40) })
    }
  })
})
