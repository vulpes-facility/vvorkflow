import { it, expect, vi } from 'vitest'
import { replaceResults } from '../src/pages/workbench/model/search'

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
