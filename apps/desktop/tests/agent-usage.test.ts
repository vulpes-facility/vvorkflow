import { expect, it } from 'vitest'
import {
  staleAt,
  usageForDisplay,
  usageFreshFor,
  usageReader,
  type AgentUsage,
} from '../src/pages/workbench/model/agent-usage.ts'
import { methods } from '../src/shared/api/engine.ts'

const report = {
  agent: 'codex',
  updatedAt: 10000,
  windows: [{ period: '5h', remainingBps: 0, resetsAt: 10300 }],
  stale: false,
} satisfies AgentUsage

it('keeps the matching display value through a slow or failed read until a live answer', () => {
  const pending = { data: undefined, isStale: true, isError: false }
  expect(usageForDisplay('codex', pending, report)).toEqual({
    report,
    stale: false,
  })
  expect(usageForDisplay('claude', pending, report).report).toBeUndefined()
  expect(
    usageForDisplay('codex', { ...pending, isError: true }, report),
  ).toEqual({
    report,
    stale: true,
  })
  const live = { ...report, windows: [], updatedAt: null }
  expect(
    usageForDisplay('codex', { ...pending, data: live }, report).report,
  ).toBe(live)
})

it('marks a snapshot stale at a reset or after fifteen minutes without a provider call', () => {
  expect(staleAt(report)).toBe(10300000)
  expect(staleAt({ ...report, windows: [] })).toBe(10900000)
  expect(staleAt({ ...report, stale: true })).toBeUndefined()
  expect(staleAt({ ...report, updatedAt: null })).toBeUndefined()
})

it('uses the remaining lifetime at receipt and bounds missing reports and clock skew', () => {
  expect(usageFreshFor(report, 10_250_000)).toBe(50_000)
  expect(usageFreshFor(report, 10_300_001)).toBe(0)
  expect(usageFreshFor({ ...report, stale: true }, 10_000_000)).toBe(0)
  expect(usageFreshFor({ ...report, updatedAt: null }, 10_000_000)).toBe(
    900_000,
  )
  expect(usageFreshFor(report, 1)).toBe(900_000)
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

it('requests a fresh provider read only once when an event reuses the query', async () => {
  const calls: boolean[] = []
  const read = usageReader(
    {
      read: async (_, options) => {
        calls.push(options?.refresh ?? false)
        return report
      },
      subscribe: () => () => {},
    },
    'codex',
    true,
  )
  await read()
  await read()
  expect(calls).toEqual([true, false])
})
