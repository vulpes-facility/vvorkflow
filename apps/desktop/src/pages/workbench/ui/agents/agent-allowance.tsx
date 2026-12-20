import { Meter } from '@base-ui/react/meter'
import { skipToken, useQuery } from '@tanstack/react-query'
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '@/shared/ui'
import {
  usageAgent,
  usageFreshFor,
  type AgentUsage,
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
const sources: Record<string, string> = {
  claude: 'Claude Code status line',
  codex: 'Codex app server',
  agy: 'Antigravity CLI',
}

interface Props {
  engine: string
  /** The name of the engine that reads the report. */
  name: string
  agent: string
  label: string
  /** Whether the engine found the program. */
  found: boolean
  /** The source of the reports, when the engine can read them for this program. */
  usage?: UsageSource
}

/**
 * The allowance of one agent: a flat row with a meter and the local reset
 * time for each limit window. The row opens the details of the report in a
 * popover.
 */
export function AgentAllowance({
  engine,
  name,
  agent,
  label,
  found,
  usage,
}: Props) {
  const read =
    usage && usageAgent(agent)
      ? async () => {
          const report = await usage.read(agent)
          if (report.agent !== agent) throw new Error('Unexpected provider')
          return report
        }
      : skipToken
  const query = useQuery({
    queryKey: ['agent-usage', engine, agent],
    queryFn: read,
    staleTime: ({ state }) => usageFreshFor(state.data, state.dataUpdatedAt),
    gcTime: Infinity,
    retry: false,
  })
  const report = query.data
  const updated = report?.updatedAt ? report.updatedAt * 1000 : undefined
  const status = !found
    ? 'Not installed'
    : read === skipToken
      ? 'Usage unavailable'
      : query.isPending
        ? 'Checking…'
        : (query.isError || query.isStale) && updated
          ? 'Stale as of ' + clock.format(updated)
          : !report?.windows.length
            ? agent === 'claude' && updated
              ? 'Waiting for limits'
              : 'Usage unavailable'
            : updated
              ? 'Updated ' + clock.format(updated)
              : 'Updated'
  return (
    <li
      className="relative grid min-w-0 gap-1 px-3 py-1.5 text-xs tabular-nums hover:bg-hover"
      aria-busy={query.isFetching}
    >
      <Popover>
        <PopoverTrigger className="flex min-h-6 min-w-0 items-center gap-2 text-left text-ui after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring">
          <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
          <span className="shrink-0 text-xs text-muted-foreground">
            {status}
          </span>
        </PopoverTrigger>
        <PopoverContent side="inline-end" align="start">
          <PopoverHeader>
            <PopoverTitle>{label} usage</PopoverTitle>
          </PopoverHeader>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs tabular-nums">
            <Detail term="Status">{status}</Detail>
            {read !== skipToken && (
              <Detail term="Source">{sources[agent]}</Detail>
            )}
            <Detail term="Engine">{name}</Detail>
            {updated && <Detail term="Updated">{date.format(updated)}</Detail>}
            {report?.details && <UsageDetails details={report.details} />}
          </dl>
        </PopoverContent>
      </Popover>
      {!!report?.windows.length && (
        <div className="grid min-w-0 grid-cols-[fit-content(30%)_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1">
          {report.windows.map(
            ({ group, period, remainingBps, resetsAt }, index) => {
              const remaining = percent.format(remainingBps / 10_000) + ' left'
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
                  <span className="text-right font-medium">{remaining}</span>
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
    </li>
  )
}

function Detail({ term, children }: { term: string; children: string }) {
  return (
    <>
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="wrap-anywhere">{children}</dd>
    </>
  )
}

function UsageDetails({
  details,
}: {
  details: NonNullable<AgentUsage['details']>
}) {
  const tokens = (value: number | null | undefined) =>
    value == null ? undefined : value.toLocaleString()
  const rows: [string, string | undefined][] = [
    ['Lifetime tokens', tokens(details.lifetimeTokens)],
    ['Input tokens', tokens(details.sessionInputTokens)],
    ['Output tokens', tokens(details.sessionOutputTokens)],
    [
      'Session cost',
      details.sessionCostMicrosUsd == null
        ? undefined
        : money.format(details.sessionCostMicrosUsd / 1_000_000),
    ],
  ]
  return rows.map(
    ([term, value]) =>
      value !== undefined && (
        <Detail key={term} term={term}>
          {value}
        </Detail>
      ),
  )
}
