import { it, expect, vi } from 'vitest'
import {
  nextAfterReplace,
  replaceResults,
  seedQuery,
  withFileMatches,
  type SearchFile,
} from '../src/pages/workbench/model/search'

it('does not write dirty files or continue after a change of workspace', async () => {
  const files = ['dirty', 'clean', 'next'].map((path) => ({
    worktree: '/w',
    path,
    matches: [
      {
        version: 'v1',
        path,
        line: 1,
        column: 0,
        preview: 'a',
        length: 1,
        start: 0,
      },
    ],
  }))
  let current = true
  const write = vi.fn(async () => {
    current = false
    return { matches: [], truncated: false }
  })
  const result = await replaceResults(
    files,
    { query: 'a', matchCase: false, wholeWord: false, regex: false },
    'b',
    write,
    (_, path) => path === 'dirty',
    () => current,
  )
  expect(write).toHaveBeenCalledTimes(1)
  expect(write).toHaveBeenCalledWith(
    expect.objectContaining({ path: 'clean', expected: 'v1' }),
  )
  expect(result.changed).toBe(1)
  expect(result.errors).toEqual([
    { worktree: '/w', path: 'dirty', message: 'Unsaved edits.' },
  ])
})

// The Search view (docs/architecture/tools.md, "Search").

it('seeds a query from a selection of 1 to 1,000 characters, escaped for a regular expression', () => {
  expect(seedQuery('', false)).toBeUndefined()
  expect(seedQuery('a\r\nb\rc', false)).toBe('a\nb\nc')
  // A character counts once, also outside the 16 bits of UTF-16.
  expect(seedQuery('😀'.repeat(1000), false)).toBe('😀'.repeat(1000))
  expect(seedQuery('x'.repeat(1001), false)).toBeUndefined()
  // The characters that regex::escape of Rust escapes.
  expect(seedQuery('a.b*(c)[d]{e}|f?^$#&-~\\+', true)).toBe(
    'a\\.b\\*\\(c\\)\\[d\\]\\{e\\}\\|f\\?\\^\\$\\#\\&\\-\\~\\\\\\+',
  )
  expect(seedQuery('one\ntwo', true)).toBe('one\ntwo')
})

const match = (path: string, line: number) => ({
  version: 'v1',
  path,
  line,
  column: 0,
  preview: 'a',
  start: 0,
  length: 1,
})
const file = (path: string, lines: number[]): SearchFile => ({
  worktree: '/w',
  path,
  matches: lines.map((line) => match(path, line)),
})

it('patches the file of one replacement, drops it with no match, and moves the focus on', () => {
  const files = [file('a', [1, 2, 3]), file('b', [1]), file('c', [4])]
  const fewer = withFileMatches(files, '/w', 'a', [
    match('a', 1),
    match('a', 3),
  ])
  expect(fewer.map(({ matches }) => matches.length)).toEqual([2, 1, 1])
  expect(fewer[1]).toBe(files[1])
  // The match at the place of the replaced one, or the last match.
  expect(nextAfterReplace(fewer, 0, files[0]!, 1)).toEqual({
    file: fewer[0],
    match: 1,
  })
  expect(nextAfterReplace(fewer, 0, files[0]!, 2)?.match).toBe(1)
  // A file with no match left gives its place to the next file, or the one
  // before it at the end.
  const none = withFileMatches(files, '/w', 'b', [])
  expect(none.map(({ path }) => path)).toEqual(['a', 'c'])
  expect(nextAfterReplace(none, 1, files[1]!, 0)).toEqual({ file: none[1] })
  const last = withFileMatches(files, '/w', 'c', [])
  expect(nextAfterReplace(last, 2, files[2]!, 0)).toEqual({ file: last[1] })
  expect(nextAfterReplace([], 0, files[0]!, 0)).toBeUndefined()
})
