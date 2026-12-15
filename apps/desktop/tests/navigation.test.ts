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
  expect(nav.back(['a'])).toEqual({ ...a, line: 34 })
  expect(nav.back(['a'])).toEqual({ ...a, column: 3 })
  expect(nav.back(['a'])).toBeUndefined()
})
