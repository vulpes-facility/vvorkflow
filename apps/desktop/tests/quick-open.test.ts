import { expect, it } from 'vitest'
import { bestFiles } from '../src/pages/workbench/model/quick-open'

it('merges the ranked files of each worktree by rank, then by the shorter path, then in their order', () => {
  const ranked = (...files: [string, number][]) =>
    files.map(([path, score]) => ({ path, score }))
  const merged = bestFiles([
    { worktree: '/a', files: ranked(['src/main.rs', 0], ['main.rs.bak', 1]) },
    { worktree: '/b', files: ranked(['main.rs', 0], ['lib/main.rs', 0]) },
  ])
  expect(merged.map(({ worktree, path }) => `${worktree}:${path}`)).toEqual([
    '/b:main.rs',
    '/a:src/main.rs',
    '/b:lib/main.rs',
    '/a:main.rs.bak',
  ])
  const many = Array.from({ length: 150 }, (_, n): [string, number] => [
    'f' + n,
    4,
  ])
  expect(bestFiles([{ worktree: '/a', files: ranked(...many) }])).toHaveLength(
    100,
  )
})
