import { useEffect, useState, type ReactNode } from 'react'
import { ArrowRight, Bot, Globe, Hash, Inbox, Info, X } from 'lucide-react'
import {
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
  IconButton,
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/shared/ui'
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
  hour: 'numeric',
  minute: '2-digit',
})

/** A row of a list of the view: a button of at least 24 px, with the focus ring inside. */
const row =
  'hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:bg-accent aria-pressed:font-medium aria-pressed:text-accent-foreground'

function location(run: MailRun, current: string, workspace: string) {
  const remote = run.remote
  const machine = remote
    ? remote.machine ||
      (platforms[remote.platform] ?? remote.platform) +
        ' ' +
        remote.engine.slice(0, 4)
    : current
  const name =
    remote?.workspace ?? run.workspace ?? workspace.split(/[\\/]/).at(-1)
  return [machine, name?.replace(/\.vvorkflow-workspace$/, '')]
    .filter(Boolean)
    .join(' / ')
}

function identity(run: MailRun) {
  return [names[run.agent], run.id.slice(0, 8)].join(' ')
}

/**
 * The Pager: the rooms, the registered agents and the messages of the
 * workspace, read only (docs/architecture/workbench.md, "Pager view"). A row
 * selects or filters; its details open in a popover or a modal, and no row
 * expands in place (docs/conventions/design.md, "Side bar views").
 */
export function MailView({
  source,
  engineName,
  workspace,
}: {
  source: MailSource
  engineName: string
  workspace: string
}) {
  const [snapshot, setSnapshot] = useState<MailSnapshot>()
  const [problem, report] = useState('')
  const [retry, refresh] = useState(0)
  const [filter, select] = useState<MailRun>()
  const [roomId, chooseRoom] = useState<string>()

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
        Loading Pager…
      </p>
    )
  const placeOf = (run: MailRun) =>
    location(run, snapshot.machine || engineName, workspace)
  const rooms = snapshot.rooms ?? []
  const room = rooms.find((item) => item.id === roomId)
  const membersOf = (members: string[]) =>
    snapshot.runs.filter((run) => members.includes(run.id))
  const runs = room ? membersOf(room.members) : snapshot.runs
  const messages = snapshot.messages.filter(
    ({ from, to, room: id }) =>
      (!room || room.id === id) &&
      (!filter || from.id === filter.id || to.id === filter.id),
  )
  return (
    <div className="min-w-0 text-ui">
      <Section label="Rooms" title="Rooms" count={rooms.length}>
        {rooms.length ? (
          <ul>
            {rooms.map(({ id, description, members }) => (
              <RoomRow
                key={id}
                id={id}
                description={description}
                members={membersOf(members)}
                selected={room?.id === id}
                placeOf={placeOf}
                onSelect={() => {
                  chooseRoom(room?.id === id ? undefined : id)
                  select(undefined)
                }}
              />
            ))}
          </ul>
        ) : (
          <p className="px-3 text-muted-foreground">No rooms</p>
        )}
      </Section>
      <Section label="Registered agents" title="Agents" count={runs.length}>
        {runs.length === 0 && (
          <p className="px-3 text-muted-foreground">No agents registered</p>
        )}
        {runs.map((run) => {
          const active = filter?.id === run.id
          const Icon = run.remote ? Globe : Bot
          const place = placeOf(run)
          return (
            <Tooltip key={run.id}>
              <TooltipTrigger
                render={<button type="button" />}
                aria-pressed={active}
                onClick={() => select(active ? undefined : run)}
                className={`grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 px-3 py-1 text-left ${row}`}
              >
                <Icon
                  aria-hidden
                  className="row-span-2 size-icon text-muted-foreground"
                />
                <span className="truncate">{names[run.agent]}</span>
                <span className="font-mono text-xs text-muted-foreground">
                  {run.id.slice(0, 4)}
                </span>
                <span className="col-span-2 truncate text-xs text-muted-foreground">
                  {place}
                </span>
              </TooltipTrigger>
              <TooltipContent
                role="tooltip"
                side="right"
                className="grid gap-1 wrap-anywhere"
              >
                <span className="font-mono">{run.id}</span>
                <span>{place}</span>
              </TooltipContent>
            </Tooltip>
          )
        })}
      </Section>
      <Section label="Messages" title="Messages" count={messages.length}>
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
              <MessageRow
                key={message.id}
                message={message}
                placeOf={placeOf}
              />
            ))}
          </ol>
        ) : (
          <div className="flex items-center gap-2 px-3 py-2 text-muted-foreground">
            <Inbox aria-hidden className="size-icon shrink-0" />
            {filter ? 'No messages for this agent' : 'No messages yet'}
          </div>
        )}
      </Section>
    </div>
  )
}

/** A section of the view, with its title and the count of its items. */
function Section({
  label,
  title,
  count,
  children,
}: {
  label: string
  title: string
  count: number
  children: ReactNode
}) {
  return (
    <section
      aria-label={label}
      className="border-b border-hairline pb-2 last:border-b-0"
    >
      <h3 className="flex min-h-8 items-center justify-between gap-2 px-3 font-medium">
        {title} <span className="text-xs text-muted-foreground">{count}</span>
      </h3>
      {children}
    </section>
  )
}

/**
 * A room: the row filters the agents and the messages, and its details
 * button opens the description and the members in a popover.
 */
function RoomRow({
  id,
  description,
  members,
  selected,
  placeOf,
  onSelect,
}: {
  id: string
  description: string
  members: MailRun[]
  selected: boolean
  placeOf: (run: MailRun) => string
  onSelect: () => void
}) {
  return (
    <li className="flex items-center pr-2">
      <button
        type="button"
        aria-pressed={selected}
        onClick={onSelect}
        className={`flex min-h-6 min-w-0 flex-1 items-center gap-2 px-3 py-1 text-left ${row}`}
      >
        <Hash
          aria-hidden
          className="size-icon shrink-0 text-muted-foreground"
        />
        <span className="flex-1 truncate">{id}</span>
        <span className="text-xs text-muted-foreground">
          {members.length}
          <span className="sr-only"> members</span>
        </span>
      </button>
      <Popover>
        <PopoverTrigger
          render={<IconButton icon={Info} label={`${id} details`} />}
        />
        <PopoverContent align="end">
          <PopoverHeader>
            <PopoverTitle>{id}</PopoverTitle>
            <PopoverDescription className="whitespace-pre-wrap select-text">
              {description || 'No description'}
            </PopoverDescription>
          </PopoverHeader>
          {members.length ? (
            <ul aria-label="Members" className="grid gap-1">
              {members.map((run) => (
                <li key={run.id}>
                  <span className="block">{identity(run)}</span>
                  <span className="text-xs text-muted-foreground">
                    {placeOf(run)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">No members registered</p>
          )}
        </PopoverContent>
      </Popover>
    </li>
  )
}

/**
 * A message: the row shows the sender, the recipient, the time and a
 * preview, and opens the full text and the delivery details in a modal.
 */
function MessageRow({
  message,
  placeOf,
}: {
  message: MailMessage
  placeOf: (run: MailRun) => string
}) {
  const { from, to } = message
  const date = new Date(message.timeMs)
  const sameAgent = from.agent === to.agent
  const sender =
    names[from.agent] + (sameAgent ? ' ' + from.id.slice(0, 4) : '')
  const recipient = names[to.agent] + (sameAgent ? ' ' + to.id.slice(0, 4) : '')
  return (
    <li>
      <Dialog>
        <DialogTrigger
          className={`grid w-full gap-1 px-3 py-2 text-left ${row}`}
        >
          <span className="flex items-start justify-between gap-2 text-xs text-muted-foreground">
            <span className="flex flex-wrap items-center gap-x-1">
              <span>{sender}</span>
              <span className="flex items-center gap-1">
                <ArrowRight aria-hidden className="size-icon-sm" />
                <span className="sr-only">to</span>
                {recipient}
              </span>
            </span>
            <time
              dateTime={date.toISOString()}
              title={date.toLocaleString()}
              className="whitespace-nowrap tabular-nums"
            >
              {clock.format(date)}
            </time>
          </span>
          <span className="line-clamp-2 wrap-anywhere">{message.body}</span>
        </DialogTrigger>
        <DialogContent className="sm:max-w-lg">
          <DialogTitle className="pr-6 wrap-anywhere">
            {sender} to {recipient}
          </DialogTitle>
          <p className="wrap-anywhere whitespace-pre-wrap select-text">
            {message.body}
          </p>
          <section className="grid gap-2">
            <h3 className="text-xs font-medium text-muted-foreground">
              Delivery details
            </h3>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 text-xs text-muted-foreground select-text">
              <dt>From</dt>
              <dd>
                <span className="block text-foreground">{identity(from)}</span>
                {placeOf(from)}
              </dd>
              <dt>To</dt>
              <dd>
                <span className="block text-foreground">{identity(to)}</span>
                {placeOf(to)}
              </dd>
              {message.room && (
                <>
                  <dt>{message.broadcast ? 'Broadcast' : 'Room'}</dt>
                  <dd>{message.room}</dd>
                </>
              )}
              <dt>Delivered</dt>
              <dd>{date.toLocaleString()}</dd>
              <dt>Message ID</dt>
              <dd className="font-mono wrap-anywhere">{message.id}</dd>
              {message.replyTo && (
                <>
                  <dt>In reply to</dt>
                  <dd className="font-mono wrap-anywhere">{message.replyTo}</dd>
                </>
              )}
            </dl>
          </section>
        </DialogContent>
      </Dialog>
    </li>
  )
}
