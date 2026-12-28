import { describe, expect, it } from 'vitest'
import type { ShareStatus } from '../src/shared/api'
import { sharingSummary } from '../src/pages/workbench/model/sharing'

const workspaces = (...statuses: ShareStatus[]) =>
  statuses.map((status, index) => ({
    key: `~/projects/w${index}`,
    name: `w${index}`,
    status,
  }))

// The row of Settings > Engine (docs/architecture/peers.md, "Shared
// workspaces", rule 13).
describe('sharingSummary', () => {
  it('counts each status in the order shared, hidden, not shared', () => {
    expect(
      sharingSummary(
        workspaces(
          'notShared',
          'shared',
          'hidden',
          'shared',
          'notShared',
          'shared',
        ),
      ),
    ).toBe('3 shared, 1 hidden, 2 not shared')
  })

  it('leaves out a status with no workspace', () => {
    expect(sharingSummary(workspaces('hidden', 'hidden'))).toBe('2 hidden')
    expect(sharingSummary(workspaces('shared', 'notShared'))).toBe(
      '1 shared, 1 not shared',
    )
  })

  it('tells an empty list', () => {
    expect(sharingSummary([])).toBe('No recent workspaces')
  })
})
