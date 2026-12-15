import { useEffect, useState } from 'react'
import {
  ArrowRight,
  Bot,
  ChevronRight,
  Globe,
  Inbox,
  Reply,
  X,
} from 'lucide-react'
import { Button, IconButton } from '@/shared/ui'
import type {
  MailMessage,
  MailRun,
  MailSnapshot,
  MailSource,
} from '../../model/mail'

const names = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity' }
const platforms: Record<string, string> = {
  windows: 'Windows',
  macos: 'macOS',
  linux: 'Linux',
}
const clock = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
})

function location(run: MailRun) {
  const remote = run.remote
  if (!remote) return 'This workspace'
  return [platforms[remote.platform] ?? remote.platform, remote.workspace]
    .filter(Boolean)
    .join(' / ')
}

function identity(run: MailRun) {
  return [names[run.agent], run.id.slice(0, 8)].join(' ')
}

export function MailView({
  source,
  workspace,
}: {
  source: MailSource
  workspace: string
}) {
  const [snapshot, setSnapshot] = useState<MailSnapshot>()
  const [problem, report] = useState('')
  const [retry, refresh] = useState(0)
  const [filter, select] = useState<MailRun>()

  useEffect(() => {
    let closed = false
    let reading = false
    let dirty = false
    // A change may arrive before a slow first response. Read once more
    // after it resolves instead of racing two snapshots.
    async function load() {
      if (reading) {
        dirty = true
        return
      }
      reading = true
      do {
        dirty = false
        try {
          const next = await source.read(workspace)
          if (!closed) {
            setSnapshot(next)
            report('')
          }
        } catch (error) {
          if (!closed)
            report(error instanceof Error ? error.message : String(error))
        }
      } while (dirty && !closed)
      reading = false
    }
    const stop = source.subscribe(() => void load())
    void load()
    return () => {
      closed = true
      stop()
    }
  }, [source, workspace, retry])

  if (problem)
    return (
      <div className="grid gap-2 px-3 py-2 text-ui">
        <p role="alert" className="wrap-anywhere text-destructive">
          {problem}
        </p>
        <Button variant="outline" size="sm" onClick={() => refresh(retry + 1)}>
          Retry
        </Button>
      </div>
    )
  if (!snapshot)
    return (
      <p role="status" className="px-3 py-2 text-ui text-muted-foreground">
        Loading mail…
      </p>
    )
  const messages = snapshot.messages.filter(
    ({ from, to }) => !filter || from.id === filter.id || to.id === filter.id,
  )
  return (
    <div className="min-w-0 text-ui">
      <section aria-label="Registered agents" className="pb-2">
        <h3 className="flex min-h-8 items-center justify-between gap-2 px-3 font-medium">
          Registered agents{' '}
          <span className="text-xs text-muted-foreground">
            {snapshot.runs.length}
          </span>
        </h3>
        {snapshot.runs.length === 0 && (
          <p className="px-3 text-muted-foreground">No agents registered</p>
        )}
        {snapshot.runs.map((run) => {
          const active = filter?.id === run.id
          const Icon = run.remote ? Globe : Bot
          return (
            <button
              type="button"
              key={run.id}
              aria-pressed={active}
              title={[run.id, run.remote?.engine].filter(Boolean).join('\n')}
              onClick={() => select(active ? undefined : run)}
              className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 px-3 py-1 text-left hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:bg-accent aria-pressed:text-accent-foreground"
            >
              <Icon aria-hidden className="size-icon text-muted-foreground" />
              <span className="truncate">{names[run.agent]}</span>
              <span className="font-mono text-xs text-muted-foreground">
                {run.id.slice(0, 8)}
              </span>
              <span className="col-start-2 col-end-4 truncate text-xs text-muted-foreground">
                {location(run)}
              </span>
            </button>
          )
        })}
      </section>
      <section aria-label="Messages" className="border-t border-hairline">
        <h3 className="flex min-h-8 items-center justify-between gap-2 px-3 font-medium">
          Messages{' '}
          <span className="text-xs text-muted-foreground">
            {messages.length}
          </span>
        </h3>
        {filter && (
          <div className="flex items-center justify-between gap-1 px-3 pb-1">
            <span className="truncate text-xs">{identity(filter)}</span>
            <IconButton
              icon={X}
              label="Clear agent filter"
              onClick={() => select(undefined)}
            />
          </div>
        )}
        {messages.length ? (
          <ol>
            {messages.map((message) => (
              <MessageRow key={message.id} message={message} />
            ))}
          </ol>
        ) : (
          <div className="flex items-center gap-2 px-3 py-2 text-muted-foreground">
            <Inbox aria-hidden className="size-icon shrink-0" />
            {filter ? 'No messages for this agent' : 'No messages yet'}
          </div>
        )}
      </section>
    </div>
  )
}

function MessageRow({ message }: { message: MailMessage }) {
  const { from, to } = message
  const [expanded, toggle] = useState(false)
  const date = new Date(message.timeMs)
  return (
    <li className="border-t border-hairline">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => toggle(!expanded)}
        className="grid w-full gap-1 px-3 py-2 text-left hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <span className="flex flex-wrap items-center gap-x-1 text-xs font-medium">
          {message.replyTo && (
            <Reply aria-label="Reply" className="size-icon" />
          )}
          {names[from.agent]}
          <ArrowRight aria-hidden className="size-icon text-muted-foreground" />
          <span className="sr-only">to</span>
          {names[to.agent]}
          <ChevronRight
            aria-hidden
            className={
              expanded ? 'ml-auto size-icon rotate-90' : 'ml-auto size-icon'
            }
          />
        </span>
        {!expanded && (
          <span className="line-clamp-2 wrap-anywhere">{message.body}</span>
        )}
        <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="truncate">
            {from.remote ? location(from) : location(to)}
          </span>
          <time
            dateTime={date.toISOString()}
            title={date.toLocaleString()}
            className="shrink-0"
          >
            {clock.format(date)}
          </time>
        </span>
      </button>
      {expanded && (
        <div className="grid min-w-0 gap-2 px-3 pb-3 wrap-anywhere select-text">
          <p className="whitespace-pre-wrap">{message.body}</p>
          <dl className="grid gap-1 text-xs text-muted-foreground">
            <dt>From</dt>
            <dd>
              {identity(from)}
              <br />
              {location(from)}
            </dd>
            <dt>To</dt>
            <dd>
              {identity(to)}
              <br />
              {location(to)}
            </dd>
            <dt>Delivered</dt>
            <dd>{date.toLocaleString()}</dd>
            <dt>Message ID</dt>
            <dd className="font-mono">{message.id}</dd>
            {message.replyTo && (
              <>
                <dt>In reply to</dt>
                <dd className="font-mono">{message.replyTo}</dd>
              </>
            )}
          </dl>
        </div>
      )}
    </li>
  )
}
