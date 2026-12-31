import type { IDockviewPanelProps } from 'dockview-react'
import { useContext, useLayoutEffect, useState } from 'react'
import { X } from 'lucide-react'
import { IconButton } from '@/shared/ui'
import type { MailSource, PagerState } from '../../model/mail'
import { identity } from './mail-labels'
import { ClearHistory, HistoryRecords } from './mail-records'
import { PagerContent } from './mail-view'
import { PagerContext } from './use-pager'
import { useMailHistory } from './use-mail-history'

export function PagerPanel({ api }: IDockviewPanelProps) {
  const pager = useContext(PagerContext)
  const setVisible = pager?.setVisible
  useLayoutEffect(() => {
    setVisible?.(api.isVisible)
    const subscription = api.onDidVisibilityChange(({ isVisible }) =>
      setVisible?.(isVisible),
    )
    return () => {
      subscription.dispose()
      setVisible?.(false)
    }
  }, [api, setVisible])
  if (!pager?.workspace || !pager.source)
    return (
      <p className="p-3 text-ui text-muted-foreground">
        {pager?.workspace
          ? 'Pager unavailable'
          : 'Open a workspace to see Pager'}
      </p>
    )
  return (
    <PagerContent pager={pager}>
      <PagerHistory key={pager.scope} pager={pager} source={pager.source} />
    </PagerContent>
  )
}

/** The member filter only narrows records. Clear always names the whole room. */
function PagerHistory({
  pager,
  source,
}: {
  pager: PagerState
  source: MailSource
}) {
  const {
    target,
    agent,
    room,
    agents,
    read,
    engineName,
    revision,
    current,
    select,
    visible,
  } = pager
  const [filter, setFilter] = useState<{ room: string; id: string }>()
  const members = room
    ? agents.filter((item) => room.members.includes(item.id))
    : []
  const member =
    filter && filter.room === room?.id
      ? members.find((item) => item.id === filter.id)
      : undefined
  if (filter && !member) setFilter(undefined)
  const history = useMailHistory(
    source,
    visible && read?.index ? target : undefined,
    revision,
  )
  const records = member
    ? history.records?.filter(
        ({ from, to }) =>
          from.id === member.id ||
          to.some(({ party }) => party.id === member.id),
      )
    : history.records
  const title = room
    ? '#' + room.id
    : agent
      ? identity(agent.agent, agent.id)
      : 'Pager'
  const scope = {
    engine: engineName,
    target,
    label: room
      ? 'the history of the room ' + room.id
      : agent
        ? 'the history of ' + title
        : 'the whole history',
  }
  return (
    <div className="flex h-full min-w-0 flex-col text-ui">
      <header className="flex flex-wrap items-center gap-2 border-b border-hairline px-3 py-2">
        <h2 className="min-w-0 flex-1 truncate font-medium" title={title}>
          {title}
        </h2>
        <span
          className="max-w-1/2 truncate text-muted-foreground"
          title={engineName}
        >
          {engineName}
        </span>
        {target && (
          <IconButton
            icon={X}
            label="Clear selection"
            onClick={() => select(undefined)}
          />
        )}
        {read?.index && (
          <ClearHistory scope={scope} clear={(named) => source.clear(named)} />
        )}
      </header>
      <section
        key={JSON.stringify([target?.kind, target?.id])}
        data-tab-focus
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- The history scrolls inside itself, and the keyboard can reach it (SC 2.1.1).
        tabIndex={0}
        aria-label={title + ' history'}
        className="min-h-0 flex-1 overflow-auto p-3 wrap-anywhere focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        {room && members.length > 0 && (
          <label className="mb-3 flex flex-wrap items-center gap-2 text-muted-foreground">
            Room member
            <select
              aria-label="Room member"
              className="h-8 min-w-0 rounded-md border border-input bg-background px-2 text-ui text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              value={member?.id ?? ''}
              onChange={(event) =>
                setFilter(
                  event.target.value
                    ? { room: room.id, id: event.target.value }
                    : undefined,
                )
              }
            >
              <option value="">All members</option>
              {members.map((item) => (
                <option key={item.id} value={item.id}>
                  {identity(item.agent, item.id)}
                </option>
              ))}
            </select>
          </label>
        )}
        <HistoryRecords
          records={records}
          problem={read?.unavailable || history.problem}
          hint={
            target ? undefined : 'Select a room or an agent to see its messages'
          }
          empty={
            member
              ? 'No messages for this agent in this room'
              : room
                ? 'No messages in this room'
                : 'No messages for this agent on this engine'
          }
          unsaved={room?.unsaved ?? agent?.unsaved ?? 0}
          current={current}
          older={history.older}
        />
      </section>
    </div>
  )
}
