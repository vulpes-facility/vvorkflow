import type { readAgentUsage } from '@/shared/api'

export type AgentUsage = Awaited<ReturnType<typeof readAgentUsage>>
export type UsageAgent = AgentUsage['agent']

export interface UsageSource {
  read: typeof readAgentUsage
  subscribe: (notify: (agent: UsageAgent) => void) => () => void
}

export function usageAgent(value: string): value is UsageAgent {
  return value === 'codex' || value === 'claude' || value === 'agy'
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
