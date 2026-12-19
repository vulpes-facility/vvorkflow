import { Meter } from '@base-ui/react/meter'
import type { UseQueryResult } from '@tanstack/react-query'
import { AgentDetails } from './agent-details'
import { staleAt, type AgentUsage } from '../../model/agent-usage'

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
  openPlugins?: () => void
  query: UseQueryResult<AgentUsage>
  name: string
  agent: string
  label: string
}

export function AgentAllowance({
  query,
  name,
  agent,
  label,
  openPlugins,
}: Props) {
  const report = query.data
  const waiting =
    agent === 'claude' && !!report?.updatedAt && !report.windows.length
  const expires = report && staleAt(report)
  const stale = query.isError || query.isStale
  return (
    <section
      className="grid min-w-0 gap-0.5 text-xs tabular-nums"
      aria-label={label + ' usage'}
      aria-busy={query.isFetching}
    >
      {query.isPending ? (
        <span className="text-muted-foreground">Checking usage…</span>
      ) : (
        <>
          {!!report?.windows.length && (
            <div className="grid min-w-0 grid-cols-[fit-content(30%)_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1">
              {report.windows.map(
                ({ group, period, remainingBps, resetsAt }, index) => {
                  const remaining =
                    percent.format(remainingBps / 10_000) + ' left'
                  return (
                    <div key={index} className="contents">
                      {group && group !== report.windows[index - 1]?.group && (
                        <span className="col-span-full mt-1 font-medium wrap-anywhere">
                          {group}
                        </span>
                      )}
                      <span className="wrap-anywhere text-muted-foreground">
                        {period}
                      </span>
                      <Meter.Root
                        value={remainingBps / 100}
                        aria-label={[group, period].filter(Boolean).join(' ')}
                        aria-valuetext={remaining}
                      >
                        <Meter.Track className="h-1.5 overflow-hidden rounded-full bg-border">
                          <Meter.Indicator className="rounded-full bg-chart-1" />
                        </Meter.Track>
                      </Meter.Root>
                      <span className="text-right font-medium">
                        {remaining}
                      </span>
                      {resetsAt && (
                        <time
                          className="col-span-full text-right text-muted-foreground"
                          dateTime={new Date(resetsAt * 1000).toISOString()}
                        >
                          Resets {date.format(resetsAt * 1000)}
                        </time>
                      )}
                    </div>
                  )
                },
              )}
            </div>
          )}
          <AgentDetails
            section={agent + '-usage-details'}
            className="text-muted-foreground"
            label={
              stale && report?.updatedAt ? (
                <span className="font-medium text-foreground">
                  Stale as of {clock.format(report.updatedAt * 1000)}
                </span>
              ) : waiting ? (
                'Waiting for limits'
              ) : !report?.windows.length ? (
                'Usage unavailable'
              ) : (
                'Usage details'
              )
            }
          >
            <div className="grid gap-1 pb-1 wrap-anywhere">
              <span>
                {agent === 'claude'
                  ? 'Claude Code status line'
                  : agent === 'codex'
                    ? 'Codex app server'
                    : 'Antigravity CLI'}{' '}
                on {name}
              </span>
              {report?.updatedAt && (
                <span>
                  Updated {date.format(report.updatedAt * 1000)} local time
                </span>
              )}
              {expires && !stale && (
                <span>Cache expires {clock.format(expires)}</span>
              )}
              {report?.details && <UsageDetails details={report.details} />}
              {!report?.windows.length &&
                (waiting ? (
                  <span>
                    Claude Code is connected. Limits depend on your plan and the
                    first API response. Use <code>/usage</code> in Claude Code
                    to check your plan directly.
                  </span>
                ) : agent === 'claude' ? (
                  <span>
                    No status line report received.{' '}
                    {openPlugins ? (
                      <button
                        className="min-h-6 text-left text-foreground underline focus-visible:outline-ring"
                        type="button"
                        onClick={openPlugins}
                      >
                        Open Plugins settings
                      </button>
                    ) : (
                      'Configure the status line on the engine computer.'
                    )}
                  </span>
                ) : (
                  <span>
                    Check sign-in and CLI support on this engine, then refresh
                    Agents.
                  </span>
                ))}
            </div>
          </AgentDetails>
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
