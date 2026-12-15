import { expect, it } from 'vitest'
import { lanes } from '../src/pages/workbench/model/graph.ts'

it('forks at a merge and reconnects to the common parent', () => {
  const rows = lanes([
    { commit: 'merge', parents: ['left', 'right'] },
    { commit: 'left', parents: ['base'] },
    { commit: 'right', parents: ['base'] },
    { commit: 'base', parents: [] },
  ])
  expect(rows.map((r) => r.lane)).toEqual([0, 0, 1, 0])
  expect(rows[0]?.edges).toEqual([
    [0, 0],
    [0, 1],
  ])
  expect(rows[2]?.edges).toEqual([
    [0, 0],
    [1, 0],
  ])
  expect(rows[3]?.edges).toEqual([])
})
