import type { UsageSource } from '../src/pages/workbench'

declare global {
  interface Window {
    /** The requests that reached the sample engine. */
    usageReads?: string[]
    usageRefreshes?: string[]
  }
}

export function sampleUsage(): UsageSource {
  let codexLeft = 6200
  let statusLine: 'waiting' | 'limits' | undefined
  return {
    async read(agent, options) {
      if (options?.refresh) (window.usageRefreshes ??= []).push(agent)
      ;(window.usageReads ??= []).push(agent)
      const now = Math.floor(Date.now() / 1000)
      if (agent === 'claude') {
        if (!statusLine)
          return { agent, windows: [], updatedAt: null, stale: false }
        if (statusLine === 'waiting')
          return {
            agent,
            stale: false,
            updatedAt: now,
            windows: [],
            details: { sessionInputTokens: 0 },
          }
        return {
          agent,
          stale: false,
          updatedAt: now,
          windows: [{ period: '5h', remainingBps: 7650, resetsAt: now + 7200 }],
          details: {
            sessionInputTokens: 1200,
            sessionOutputTokens: 458,
            sessionCostMicrosUsd: 142500,
          },
        }
      }
      if (agent === 'agy')
        return {
          agent,
          updatedAt: now - 3600,
          stale: true,
          windows: [
            {
              group: 'Gemini Models',
              period: 'Weekly',
              remainingBps: 9600,
              resetsAt: now + 172800,
            },
            {
              group: 'Gemini Models',
              period: '5h',
              remainingBps: 2000,
              resetsAt: now + 7200,
            },
            {
              group: 'Claude and GPT models',
              period: 'Weekly',
              remainingBps: 0,
              resetsAt: null,
            },
          ],
        }
      return {
        agent,
        stale: false,
        updatedAt: now,
        windows: [
          { period: '5h', remainingBps: codexLeft, resetsAt: now + 3600 },
          { period: 'Weekly', remainingBps: 8800, resetsAt: now + 259200 },
        ],
        details: { lifetimeTokens: 23000 },
      }
    },
    subscribe(notify) {
      const receive = (event: Event) => {
        statusLine =
          event instanceof CustomEvent && event.detail === 'waiting'
            ? 'waiting'
            : 'limits'
        notify('claude')
      }
      const refreshed = () => {
        codexLeft = 4100
        notify('codex')
      }
      window.addEventListener('example-usage-refresh', refreshed)
      window.addEventListener('example-status-line', receive)
      return () => {
        window.removeEventListener('example-status-line', receive)
        window.removeEventListener('example-usage-refresh', refreshed)
      }
    },
  }
}
