import { expect, it } from 'vitest'
import { Navigation } from '../src/pages/workbench/model/navigation.ts'

it('keeps jumps and file changes, skips closed roots and does not record each key', () => {
  const nav = new Navigation()
  const a = { worktree: 'a', path: 'src/file', line: 4, column: 1 }
  const b = { ...a, worktree: 'b' }
  nav.visit(b, true)
  nav.visit(a, true)
  nav.visit({ ...a, column: 3 }, false)
  nav.visit({ ...a, line: 34 }, true)
  nav.visit({ ...a, path: 'file' }, true)
  expect(nav.back(['a'], { ...a, path: 'file' })).toEqual({ ...a, line: 34 })
  expect(nav.back(['a'], a)).toEqual({ ...a, column: 3 })
  expect(nav.back(['a'], a)).toBeUndefined()
})

it('goes back from another tab to the place that the user left', () => {
  const nav = new Navigation()
  const a = { worktree: 'a', path: 'notes.md', line: 1, column: 1 }
  nav.visit(a, true)
  nav.visit({ ...a, line: 3 }, true)
  // A media tab, a diff of the file or a terminal.
  expect(nav.back(['a'], { worktree: 'a', path: 'photo.jpg' })).toEqual({
    ...a,
    line: 3,
  })
  expect(nav.back(['a'], undefined)).toEqual({ ...a, line: 3 })
  // The editor of the file again.
  expect(nav.back(['a'], a)).toEqual(a)
  // A closed worktree keeps no place.
  expect(nav.back(['b'], undefined)).toBeUndefined()
})
