import { useState } from 'react'
import {
  ArrowRight,
  Check,
  CheckCheck,
  CircleAlert,
  Clock,
  Inbox,
  Trash2,
} from 'lucide-react'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  IconButton,
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '@/shared/ui'
import { counted, displayPath, errorText, plural } from '@/shared/lib'
import {
  deliveryState,
  type DeliveryState,
  type MailHistoryTarget,
  type MailRecord,
} from '../../model/mail'
import {
  clock,
  identity,
  launchedWith,
  nameOf,
  partyPlace,
  row,
  shortName,
} from './mail-labels'

const states: Record<
  DeliveryState,
  { icon: typeof Check; label: string; className?: string }
> = {
  failed: {
    icon: CircleAlert,
    label: 'Not delivered',
    className: 'text-destructive',
  },
  pending: { icon: Clock, label: 'Delivery pending' },
  delivered: { icon: Check, label: 'Delivered, not acknowledged' },
  acknowledged: { icon: CheckCheck, label: 'Acknowledged' },
}

const deliveries: Record<MailRecord['to'][number]['delivery'], string> = {
  pending: 'Pending',
  accepted: 'Delivered',
  duplicate: 'Delivered',
  full: 'Inbox full',
  gone: 'Run ended',
  absent: 'Not in the room',
  failed: 'Not sent',
}

function Time({ ms }: { ms: number }) {
  const date = new Date(ms)
  return (
    <time
      dateTime={date.toISOString()}
      title={date.toLocaleString()}
      className="whitespace-nowrap tabular-nums"
    >
      {clock.format(date)}
    </time>
  )
}

/**
 * The records of the selected agent or room, newest first
 * (docs/conventions/design.md, "Pager").
 */
export function MessagesSection({
  records,
  problem,
  hint,
  empty,
  unsaved,
  current,
  older,
}: {
  /** The records, or none while the first page loads. */
  records?: MailRecord[]
  problem: string
  /** The text without a selection. */
  hint?: string
  /** The text of a selection without records. */
  empty: string
  /** The changes of the selection that the engine could not save. */
  unsaved: number
  current: string
  older?: () => void
}) {
  return (
    <>
      {unsaved > 0 && !hint && !problem && (
        <p className="flex items-center gap-2 px-3 py-1">
          <CircleAlert
            aria-hidden
            className="size-icon shrink-0 text-destructive"
          />
          {counted(unsaved, 'record')} {plural(unsaved, 'was', 'were')} not
          saved
        </p>
      )}
      {problem ? (
        <p role="alert" className="px-3 py-1 wrap-anywhere text-destructive">
          {problem}
        </p>
      ) : hint || records?.length === 0 ? (
        <div className="flex items-center gap-2 px-3 py-2 text-muted-foreground">
          <Inbox aria-hidden className="size-icon shrink-0" />
          {hint ?? empty}
        </div>
      ) : records ? (
        <ol>
          {records.map((record) =>
            record.kind === 'message' ? (
              <MessageRow key={record.id} record={record} current={current} />
            ) : (
              <ChangeRow key={record.id} record={record} />
            ),
          )}
        </ol>
      ) : (
        <p role="status" className="px-3 py-1 text-muted-foreground">
          Loading messages…
        </p>
      )}
      {older && !problem && (
        <div className="px-3 pt-1">
          <Button variant="ghost" size="sm" onClick={older}>
            Show older
          </Button>
        </div>
      )}
    </>
  )
}

/** The labels of the sender and the recipient of a message. */
function parties(record: MailRecord) {
  const [first] = record.to
  const same = !record.broadcast && first?.party.agent === record.from.agent
  const label = (party: MailRecord['from']) =>
    nameOf(party.agent) + (same ? ' ' + party.id.slice(0, 4) : '')
  const recipient = record.broadcast
    ? `#${record.room}`
    : first
      ? label(first.party)
      : 'No recipient'
  return { sender: label(record.from), recipient }
}

/**
 * A message: the row shows the sender, the recipient, the time, the state of
 * the delivery and a preview, and opens the full text and each delivery in a
 * modal.
 */
function MessageRow({
  record,
  current,
}: {
  record: MailRecord
  current: string
}) {
  const { sender, recipient } = parties(record)
  const state = states[deliveryState(record)]
  const Mark = state.icon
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
            <span className="flex items-center gap-1">
              <Mark
                aria-hidden
                className={`size-icon-sm ${state.className ?? ''}`}
              />
              <span className="sr-only">{state.label}</span>
              <Time ms={record.timeMs} />
            </span>
          </span>
          <span className="line-clamp-2 wrap-anywhere">{record.body}</span>
        </DialogTrigger>
        <DialogContent className="sm:max-w-lg">
          <DialogTitle className="pr-6">
            {sender} to {recipient}
          </DialogTitle>
          <p className="whitespace-pre-wrap select-text">{record.body}</p>
          <section className="grid gap-2">
            <h3 className="text-xs font-medium text-muted-foreground">
              Delivery details
            </h3>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 text-xs text-muted-foreground select-text">
              <dt>From</dt>
              <dd>
                <span className="block text-foreground">
                  {identity(record.from.agent, record.from.id)}
                </span>
                {partyPlace(record.from, current)}
              </dd>
              {record.room && (
                <>
                  <dt>{record.broadcast ? 'Broadcast' : 'Room'}</dt>
                  <dd>{record.room}</dd>
                </>
              )}
              <dt>Sent</dt>
              <dd>{new Date(record.timeMs).toLocaleString()}</dd>
              <dt>Message ID</dt>
              <dd className="font-mono">{record.id}</dd>
              {record.replyTo && (
                <>
                  <dt>In reply to</dt>
                  <dd className="font-mono">{record.replyTo}</dd>
                </>
              )}
            </dl>
          </section>
          <section className="grid gap-2">
            <h3 className="text-xs font-medium text-muted-foreground">
              Recipients
            </h3>
            <ul
              aria-label="Recipients"
              className="grid gap-2 text-xs text-muted-foreground select-text"
            >
              {record.to.map((to) => (
                <li
                  key={to.message ?? to.party.id}
                  className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3"
                >
                  <span className="min-w-0">
                    <span className="block text-foreground">
                      {identity(to.party.agent, to.party.id)}
                    </span>
                    {partyPlace(to.party, current)}
                  </span>
                  <span className="text-right">
                    <span className="block text-foreground">
                      {deliveries[to.delivery]}
                    </span>
                    {to.ackedMs != null
                      ? `Acknowledged ${new Date(to.ackedMs).toLocaleString()}`
                      : to.delivery === 'accepted' ||
                          to.delivery === 'duplicate'
                        ? 'Not acknowledged'
                        : null}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </DialogContent>
      </Dialog>
    </li>
  )
}

/**
 * A join, a leave or a new description of a room. A new description opens
 * in a popover.
 */
function ChangeRow({ record }: { record: MailRecord }) {
  const who = shortName(record.from.agent, record.from.id)
  const line = 'flex items-center justify-between gap-2 px-3 py-1 text-xs'
  if (record.kind === 'launch' && record.launch)
    return <LaunchRow record={record} launch={record.launch} who={who} />
  if (record.kind !== 'describe')
    return (
      <li className={`${line} text-muted-foreground`}>
        <span className="truncate">
          {who} {record.kind === 'join' ? 'joined' : 'left'}
        </span>
        <Time ms={record.timeMs} />
      </li>
    )
  return (
    <li>
      <Popover>
        <PopoverTrigger
          className={`${line} w-full text-left text-muted-foreground ${row}`}
        >
          <span className="truncate">{who} changed the description</span>
          <Time ms={record.timeMs} />
        </PopoverTrigger>
        <PopoverContent align="start">
          <PopoverHeader>
            <PopoverTitle>New description</PopoverTitle>
            <PopoverDescription className="wrap-anywhere whitespace-pre-wrap select-text">
              {record.description || 'No description'}
            </PopoverDescription>
          </PopoverHeader>
        </PopoverContent>
      </Popover>
    </li>
  )
}

/**
 * A terminal that the agent of a ledger launched. Its folder, its terminal
 * and the agent in it open in a popover.
 */
function LaunchRow({
  record,
  launch,
  who,
}: {
  record: MailRecord
  launch: NonNullable<MailRecord['launch']>
  who: string
}) {
  const details: [string, string | undefined | null][] = [
    ['Profile', launch.profile],
    ['Model', launch.model],
    ['Effort', launch.effort],
    ['Folder', launch.folder && displayPath(launch.folder)],
    ['Terminal', launch.session],
    ['Agent', launch.child],
  ]
  return (
    <li>
      <Popover>
        <PopoverTrigger
          className={`flex w-full items-center justify-between gap-2 px-3 py-1 text-left text-xs text-muted-foreground ${row}`}
        >
          <span className="truncate">
            {who} launched {launchedWith(launch)}
          </span>
          <Time ms={record.timeMs} />
        </PopoverTrigger>
        <PopoverContent align="start">
          <PopoverHeader>
            <PopoverTitle>Launch</PopoverTitle>
          </PopoverHeader>
          <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
            {details.map(
              ([label, value]) =>
                value && (
                  <div key={label} className="contents">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="wrap-anywhere select-text">{value}</dd>
                  </div>
                ),
            )}
          </dl>
          {launch.prompt && (
            <label className="grid min-w-0 shrink-0 gap-1 text-xs text-muted-foreground">
              First prompt
              <textarea
                readOnly
                rows={3}
                value={launch.prompt}
                className="field-sizing-content max-h-32 min-h-6 w-full min-w-0 resize-none overflow-y-auto rounded-sm bg-secondary px-2 py-1 wrap-anywhere whitespace-pre-wrap text-foreground outline-none select-text focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>
          )}
        </PopoverContent>
      </Popover>
    </li>
  )
}

/** What a clear names: one ledger, one room log, or without a target all. */
export interface ClearScope {
  engine: string
  target?: MailHistoryTarget
  /** The scope in words, such as "the history of the room release". */
  label: string
}

const sameScope = (a: ClearScope, b: ClearScope) =>
  a.engine === b.engine &&
  a.target?.kind === b.target?.kind &&
  a.target?.id === b.target?.id

/**
 * "Clear history" in the header of Messages, and its confirmation. The
 * confirmation binds the scope that it names when it opens, clears only
 * that scope, and closes when the selection or the engine no longer has it
 * (docs/conventions/design.md, "Side bar views").
 */
export function ClearHistory({
  scope,
  clear,
}: {
  scope: ClearScope
  clear: (target?: MailHistoryTarget) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  // The scope that the confirmation names, which stays while it closes.
  const [named, name] = useState(scope)
  const [pending, setPending] = useState(false)
  const [problem, report] = useState('')
  if (open && !pending && !sameScope(named, scope)) {
    setOpen(false)
    report('')
  }
  const confirm = async () => {
    setPending(true)
    await Promise.resolve()
      .then(() => clear(named.target))
      .then(() => setOpen(false))
      .catch((error: unknown) => report(errorText(error)))
      .finally(() => setPending(false))
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return
        if (next) name(scope)
        setOpen(next)
        report('')
      }}
    >
      <DialogTrigger
        render={<IconButton icon={Trash2} label="Clear history" />}
      />
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Clear history?</DialogTitle>
          <DialogDescription>
            This clears {named.label} on {named.engine}. Messages that a
            recipient has not acknowledged stay.
          </DialogDescription>
        </DialogHeader>
        {problem && (
          <p role="alert" className="text-destructive">
            {problem}
          </p>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={() => setOpen(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={pending}
            onClick={() => void confirm()}
          >
            Clear history
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
