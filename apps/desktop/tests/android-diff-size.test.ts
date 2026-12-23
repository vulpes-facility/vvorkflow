import { expect, it } from 'vitest'
import {
  DIFF_LIMIT,
  overLimit,
  oversizedDiff,
} from '../src/pages/android/model/diff-size'

it('shows a diff up to the limit of lines and characters, for both texts together', () => {
  const lines = (count: number) => 'line\n'.repeat(count - 1) + 'line'
  expect(oversizedDiff('', '')).toBeUndefined()
  expect(oversizedDiff(lines(10_000), lines(10_000))).toBeUndefined()
  expect(oversizedDiff(lines(10_000), lines(10_001))).toEqual({
    unit: 'lines',
    count: 20_001,
  })
  // A text that ends with a line break has an empty last line, as in the editor.
  expect(oversizedDiff('a\n', '')).toBeUndefined()
  expect(oversizedDiff(lines(20_000) + '\n', '')).toEqual({
    unit: 'lines',
    count: 20_001,
  })
  // A few long lines, such as a minified file.
  const long = 'x'.repeat(DIFF_LIMIT.characters / 2)
  expect(oversizedDiff(long, long)).toBeUndefined()
  expect(oversizedDiff(long, long + 'x')).toEqual({
    unit: 'characters',
    count: DIFF_LIMIT.characters + 1,
  })
})

it('shows a diff up to the limit of removed lines, which the editor draws also out of sight', () => {
  expect(overLimit('removedLines', 0)).toBeUndefined()
  expect(overLimit('removedLines', DIFF_LIMIT.removedLines)).toBeUndefined()
  expect(overLimit('removedLines', DIFF_LIMIT.removedLines + 1)).toEqual({
    unit: 'removedLines',
    count: 2_001,
  })
})
