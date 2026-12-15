import { expect, it } from 'vitest'
import {
  staleAt,
  type AgentUsage,
} from '../src/pages/workbench/model/agent-usage.ts'
import { methods } from '../src/shared/api/engine.ts'

const report = {
  agent: 'codex',
  updatedAt: 10000,
  windows: [{ period: '5h', remainingBps: 0, resetsAt: 10300 }],
  stale: false,
} satisfies AgentUsage

it('marks a snapshot stale at a reset or after fifteen minutes without a provider call', () => {
  expect(staleAt(report)).toBe(10300000)
  expect(staleAt({ ...report, windows: [] })).toBe(10900000)
  expect(staleAt({ ...report, stale: true })).toBeUndefined()
  expect(staleAt({ ...report, updatedAt: null })).toBeUndefined()
})

it('rejects malformed quotas and invalid reset times on the remote connection', () => {
  const schema = methods['agent.usage'].result
  expect(schema.safeParse(report).success).toBe(true)
  for (const invalid of [
    { remainingBps: 10001 },
    { remainingBps: -1 },
    { resetsAt: 1e15 },
    { resetsAt: -1 },
  ]) {
    expect(
      schema.safeParse({
        ...report,
        windows: [{ ...report.windows[0], ...invalid }],
      }).success,
    ).toBe(false)
  }
})
