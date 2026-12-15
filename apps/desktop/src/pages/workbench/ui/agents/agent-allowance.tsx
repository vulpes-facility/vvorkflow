import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { RotateCcw } from 'lucide-react'
import {
  staleAt,
  type AgentUsage,
  type UsageAgent,
  type UsageSource,
} from '../../model/agent-usage'

const percent = new Intl.NumberFormat(undefined, {
  style: 'percent',
  maximumFractionDigits: 2,
})
const money = new Intl.NumberFormat(undefined, {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 4,
})
const date = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
})
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })

interface Props {
  source: UsageSource
  engine: string
  name: string
  agent: UsageAgent
  label: string
}

export function AgentAllowance({ source, engine, name, agent, label }: Props) {
  const query = useQuery({
    queryKey: ['agent-usage', engine, agent],
    queryFn: async () => {
      const report = await source.read(agent)
      if (report.agent !== agent) throw new Error('Unexpected provider')
      return report
    },
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: 'always',
    retry: false,
    gcTime: 0,
  })
  const report = query.data
  const expires = report && staleAt(report)
  const [expired, setExpired] = useState<number>()
  useEffect(() => {
    if (!expires) return
    const timer = setTimeout(
      () => setExpired(expires),
      Math.max(0, expires - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [expires])
  const stale =
    !!report?.updatedAt &&
    (query.isError || report.stale || expired === expires)
  return (
    <section
      className="col-start-2 col-end-4 grid min-w-0 gap-0.5 text-xs tabular-nums"
      aria-label={label + ' usage'}
      aria-busy={query.isFetching}
    >
      {query.isPending ? (
        <span className="text-muted-foreground">Checking usage…</span>
      ) : (
        <>
          {report?.windows.map((window, index) => (
            <div key={index} className="grid gap-0.5">
              {window.group &&
                window.group !== report.windows[index - 1]?.group && (
                  <span className="mt-1 font-medium wrap-anywhere">
                    {window.group}
                  </span>
                )}
              <div className="flex flex-wrap items-center justify-between gap-x-2">
                <span className="flex flex-wrap gap-x-1.5">
                  <span className="text-muted-foreground">{window.period}</span>
                  <span className="font-medium">
                    {percent.format(window.remainingBps / 10_000)} left
                  </span>
                </span>
                {window.resetsAt && (
                  <time
                    className="inline-flex items-center gap-1 text-muted-foreground"
                    dateTime={new Date(window.resetsAt * 1000).toISOString()}
                    title={
                      'Local reset time ' + date.format(window.resetsAt * 1000)
                    }
                  >
                    <RotateCcw aria-hidden className="size-3" />
                    <span className="sr-only">Resets </span>
                    {date.format(window.resetsAt * 1000)}
                  </time>
                )}
              </div>
            </div>
          ))}
          <details className="text-muted-foreground">
            <summary className="min-h-6 cursor-pointer content-center focus-visible:outline-ring">
              {stale && report?.updatedAt ? (
                <span className="font-medium text-foreground">
                  Stale as of {clock.format(report.updatedAt * 1000)}
                </span>
              ) : !report?.windows.length ? (
                'Usage unavailable'
              ) : report.updatedAt ? (
                'Updated ' + clock.format(report.updatedAt * 1000)
              ) : (
                'Usage details'
              )}
            </summary>
            <div className="grid gap-1 pb-1 wrap-anywhere">
              <span>
                {agent === 'claude'
                  ? 'Last reporting Claude Code session'
                  : 'Signed-in account'}{' '}
                on {name}
              </span>
              {report?.updatedAt && (
                <span>
                  Updated {date.format(report.updatedAt * 1000)} local time
                </span>
              )}
              {report?.details && <UsageDetails details={report.details} />}
              {!report?.windows.length &&
                (agent === 'claude' ? (
                  <ClaudeSetup />
                ) : (
                  <span>
                    Check sign-in and CLI support on this engine, then refresh
                    Agents.
                  </span>
                ))}
            </div>
          </details>
        </>
      )}
    </section>
  )
}

function UsageDetails({
  details,
}: {
  details: NonNullable<AgentUsage['details']>
}) {
  return (
    <>
      {details.lifetimeTokens != null && (
        <span>Lifetime tokens {details.lifetimeTokens.toLocaleString()}</span>
      )}
      {details.sessionInputTokens != null && (
        <span>Input tokens {details.sessionInputTokens.toLocaleString()}</span>
      )}
      {details.sessionOutputTokens != null && (
        <span>
          Output tokens {details.sessionOutputTokens.toLocaleString()}
        </span>
      )}
      {details.sessionCostMicrosUsd != null && (
        <span>
          Session cost {money.format(details.sessionCostMicrosUsd / 1_000_000)}
        </span>
      )}
    </>
  )
}

function ClaudeSetup() {
  return (
    <>
      <span>
        Claude Code reports limits through its status line. In a workspace
        terminal, use this command in your status line setup.
      </span>
      <code className="text-foreground select-text">
        "$VVORKFLOW_CLI" usage claude
      </code>
      <span>
        For an existing script, pipe the status input through this command with{' '}
        <code>--passthrough</code> first. Your settings stay unchanged.
      </span>
    </>
  )
}
