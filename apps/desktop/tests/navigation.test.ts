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

it('goes forward to each place that Go back left, until a new place', () => {
  const nav = new Navigation()
  const a = { worktree: 'a', path: 'notes.md', line: 1, column: 0 }
  const b = { ...a, path: 'main.rs', line: 20 }
  nav.visit(a, true)
  nav.visit({ ...a, line: 10 }, true)
  nav.visit(b, true)
  expect(nav.forward(['a'])).toBeUndefined()
  expect(nav.back(['a'], b)).toEqual({ ...a, line: 10 })
  expect(nav.back(['a'], a)).toEqual(a)
  expect(nav.forward(['a'])).toEqual({ ...a, line: 10 })
  expect(nav.forward(['a'])).toEqual(b)
  expect(nav.forward(['a'])).toBeUndefined()
  expect(nav.back(['a'], b)).toEqual({ ...a, line: 10 })
  // A new place clears the places to go forward to.
  nav.visit({ ...a, line: 10 }, true)
  nav.visit({ ...a, line: 30 }, true)
  expect(nav.forward(['a'])).toBeUndefined()
  expect(nav.back(['a'], a)).toEqual({ ...a, line: 10 })
})

it('adds nothing and clears nothing for the places that a move shows', () => {
  const nav = new Navigation()
  const a = { worktree: 'a', path: 'notes.md', line: 1, column: 0 }
  const b = { ...a, path: 'main.rs', line: 20 }
  nav.visit({ ...a, line: 10 }, true)
  nav.visit(b, true)
  expect(nav.back(['a'], b)).toEqual({ ...a, line: 10 })
  // The tab of a.md shows its last cursor, and then the move reveals the
  // place; a cursor move after it is the user's.
  nav.visit({ ...a, line: 4 }, false)
  nav.visit({ ...a, line: 10 }, true)
  expect(nav.forward(['a'])).toEqual(b)
  nav.visit({ ...b, line: 7 }, false)
  nav.visit(b, true)
  expect(nav.back(['a'], b)).toEqual({ ...a, line: 10 })
  nav.visit({ ...a, line: 10 }, true)
  // Another tab before the place shows ends the move.
  expect(nav.forward(['a'])).toEqual(b)
  nav.visit({ ...a, line: 2 }, false)
  expect(nav.back(['a'], a)).toEqual(b)
})

it('skips the closed roots and follows a rename in each list', () => {
  const nav = new Navigation()
  const a = { worktree: 'a', path: 'src/x.ts', line: 1, column: 0 }
  const b = { ...a, worktree: 'b' }
  nav.visit(a, true)
  nav.visit(b, true)
  nav.visit({ ...a, line: 5 }, true)
  expect(nav.back(['a', 'b'], a)).toEqual(b)
  expect(nav.back(['a', 'b'], b)).toEqual(a)
  nav.move('a', 'src', 'lib')
  expect(nav.forward(['a'])).toEqual({ ...a, path: 'lib/x.ts', line: 5 })
  expect(nav.back(['a'], { worktree: 'a', path: 'lib/x.ts' })).toEqual({
    ...a,
    path: 'lib/x.ts',
  })
})
