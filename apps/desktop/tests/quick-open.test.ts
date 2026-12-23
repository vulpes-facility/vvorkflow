import { expect, it } from 'vitest'
import { quickOpenFile } from '../src/shared/lib'

it('shows the name of a file and its folder, after its worktree when the list has more than one', () => {
  const file = { worktree: '/home/alex/atlas', path: 'src/jobs/queue.ts' }
  expect(quickOpenFile(file, false)).toEqual({
    id: '/home/alex/atlas\0src/jobs/queue.ts',
    worktree: '/home/alex/atlas',
    path: 'src/jobs/queue.ts',
    name: 'queue.ts',
    detail: 'src/jobs',
  })
  expect(quickOpenFile(file, true).detail).toBe('/home/alex/atlas/src/jobs')
  // A file at the root of its worktree.
  expect(quickOpenFile({ ...file, path: 'README.md' }, false).detail).toBe('')
  expect(quickOpenFile({ ...file, path: 'README.md' }, true).detail).toBe(
    '/home/alex/atlas',
  )
  // A worktree of an engine on Windows keeps its separators.
  expect(
    quickOpenFile(
      { worktree: '\\\\?\\C:\\Users\\alex\\atlas', path: 'src/main.rs' },
      true,
    ).detail,
  ).toBe('C:\\Users\\alex\\atlas\\src')
})
