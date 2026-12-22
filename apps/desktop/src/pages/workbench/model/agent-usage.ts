import type { readAgentUsage } from '@/shared/api'

export type AgentUsage = Awaited<ReturnType<typeof readAgentUsage>>
export type UsageAgent = AgentUsage['agent']

export interface UsageSource {
  read: (
    agent: UsageAgent,
    options?: { refresh?: boolean },
  ) => Promise<AgentUsage>
  subscribe: (notify: (agent: UsageAgent) => void) => () => void
}

export function usageAgent(value: string): value is UsageAgent {
  return value === 'codex' || value === 'claude' || value === 'agy'
}

/** A manual refresh bypasses the engine cache for one read only.
 * The query client can reuse this function on a later change event.
 */
export function usageReader(
  source: UsageSource,
  agent: UsageAgent,
  refresh = false,
) {
  return async () => {
    const force = refresh
    refresh = false
    const report = await source.read(agent, { refresh: force })
    if (report.agent !== agent) throw new Error('Unexpected provider')
    return report
  }
}

const lifetime = 15 * 60_000

/** The first reset or the end of the provider snapshot's lifetime. */
export function staleAt(report: AgentUsage): number | undefined {
  if (!report.updatedAt || report.stale) return
  return Math.min(
    report.updatedAt * 1000 + lifetime,
    ...report.windows.flatMap(({ resetsAt }) =>
      resetsAt ? [resetsAt * 1000] : [],
    ),
  )
}

/** TanStack measures freshness from receipt. A late report must not get another 15 minutes. */
export function usageFreshFor(
  report: AgentUsage | undefined,
  received: number,
) {
  if (!report || report.stale) return 0
  const expires = staleAt(report)
  return expires === undefined
    ? lifetime
    : Math.max(0, Math.min(lifetime, expires - received))
}
