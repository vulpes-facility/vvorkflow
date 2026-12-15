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

/** Change the label once, without making an extra provider request. */
export function staleAt(report: AgentUsage): number | undefined {
  if (!report.updatedAt || report.stale) return
  return (
    Math.min(
      report.updatedAt + 15 * 60,
      ...report.windows.flatMap(({ resetsAt }) => (resetsAt ? [resetsAt] : [])),
    ) * 1000
  )
}
