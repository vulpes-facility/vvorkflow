import { useEffect, useState } from 'react'
import { Bot, BotOff, Globe, Hash, Info, X } from 'lucide-react'
import {
  Button,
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
import { errorText, plural } from '@/shared/lib'
import {
  pagerAgents,
  pagerRooms,
  type MailHistory,
  type MailHistoryTarget,
  type MailSnapshot,
  type MailSource,
  type PagerAgent,
  type PagerRoom,
} from '../../model/mail'
import { SideBarSection } from '../side-bar/side-bar-section'
import {
  identity,
  launchLine,
  nameOf,
  place,
  row,
  runPlace,
} from './mail-labels'
import { ClearHistory, MessagesSection } from './mail-records'
import { useMailHistory } from './use-mail-history'

interface Read {
  snapshot: MailSnapshot
  /** The index of the history, or why the engine has none. */
  index?: MailHistory
  unavailable: string
}

/**
 * The Pager: the rooms and the agents of the engine now and in its history,
 * and the records of the selected room or agent, read only
 * (docs/architecture/workbench.md, "Pager view"). A row selects; its details
 * open in a popover or a modal, and no row expands in place
 * (docs/conventions/design.md, "Side bar views").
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
  const [read, setRead] = useState<Read>()
  const [problem, report] = useState('')
  const [retry, refresh] = useState(0)
  // Each read of the live state reads the shown records again.
  const [revision, setRevision] = useState(0)
  const [agentId, chooseAgent] = useState<string>()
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
          const [snapshot, index] = await Promise.all([
            source.read(),
            source.history({}).then(
              (index) => ({ index, unavailable: '' }),
              (error: unknown) => ({
                index: undefined,
                unavailable: errorText(error),
              }),
            ),
          ])
          if (!closed) {
            setRead({ snapshot, ...index })
            setRevision((value) => value + 1)
            report('')
          }
        } catch (error) {
          if (!closed) report(errorText(error))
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
  }, [source, retry])

  const rooms = read ? pagerRooms(read.snapshot, read.index) : []
  const agents = read ? pagerAgents(read.snapshot, read.index) : []
  const room = rooms.find((item) => item.id === roomId)
  const agent = agents.find((item) => item.id === agentId)
  // A room or an agent that is gone ends its selection, so that a later one
  // with the same id starts unselected.
  if (read && roomId !== undefined && !room) chooseRoom(undefined)
  if (read && agentId !== undefined && !agent) chooseAgent(undefined)
  // A room reads its room log, which also has the agents of other
  // engines; an agent alone reads its ledger.
  const target: MailHistoryTarget | undefined = room
    ? { kind: 'room', id: room.id }
    : agent && { kind: 'agent', id: agent.id }
  const history = useMailHistory(
    source,
    read?.index ? target : undefined,
    revision,
  )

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
  if (!read)
    return (
      <p role="status" className="px-3 py-2 text-ui text-muted-foreground">
        Loading Pager…
      </p>
    )
  const current = read.snapshot.machine || engineName
  const placeOf = (item: PagerAgent) =>
    item.run
      ? runPlace(item.run, current, workspace)
      : place(current, item.workspace)
  const shown = room
    ? agents.filter((item) => room.members.includes(item.id))
    : agents
  // An agent in a room: its own records of that room.
  const records =
    agent && room
      ? history.records?.filter(
          ({ from, to }) =>
            from.id === agent.id ||
            to.some(({ party }) => party.id === agent.id),
        )
      : history.records
  const scope = {
    engine: engineName,
    target,
    label: room
      ? `the history of the room ${room.id}`
      : agent
        ? `the history of ${identity(agent.agent, agent.id)}`
        : 'the whole history',
  }
  return (
    <div className="min-w-0 text-ui">
      <SideBarSection title="Rooms" count={rooms.length}>
        {rooms.length ? (
          <ul>
            {rooms.map((item) => (
              <RoomRow
                key={item.id}
                room={item}
                members={agents.filter((a) => item.members.includes(a.id))}
                selected={room?.id === item.id}
                placeOf={placeOf}
                onSelect={() => {
                  chooseRoom(room?.id === item.id ? undefined : item.id)
                  chooseAgent(undefined)
                }}
              />
            ))}
          </ul>
        ) : (
          <p className="px-3 text-muted-foreground">No rooms</p>
        )}
      </SideBarSection>
      <SideBarSection title="Agents" count={shown.length}>
        {shown.length === 0 && (
          <p className="px-3 text-muted-foreground">
            {room ? 'No members now' : 'No agents registered'}
          </p>
        )}
        {shown.map((item) => (
          <AgentRow
            key={item.id}
            agent={item}
            place={placeOf(item)}
            launch={
              item.run &&
              launchLine(
                item.run,
                agents.find((other) => other.id === item.run?.launchedBy),
              )
            }
            selected={agent?.id === item.id}
            onSelect={() =>
              chooseAgent(agent?.id === item.id ? undefined : item.id)
            }
          />
        ))}
      </SideBarSection>
      <SideBarSection
        title="Messages"
        count={target ? (records?.length ?? 0) : 0}
        actions={
          read.index && (
            <ClearHistory
              scope={scope}
              clear={(named) => source.clear(named)}
            />
          )
        }
      >
        {agent && (
          <div className="flex items-center justify-between gap-1 px-3 pb-1">
            <span className="truncate text-xs">
              {identity(agent.agent, agent.id)}
            </span>
            <IconButton
              icon={X}
              label="Clear agent selection"
              onClick={() => chooseAgent(undefined)}
            />
          </div>
        )}
        <MessagesSection
          records={records}
          problem={read.unavailable || history.problem}
          hint={
            target ? undefined : 'Select a room or an agent to see its messages'
          }
          empty={
            !room
              ? 'No messages for this agent on this engine'
              : agent
                ? 'No messages for this agent in this room'
                : 'No messages in this room'
          }
          unsaved={room ? room.unsaved : (agent?.unsaved ?? 0)}
          current={current}
          older={history.older}
        />
      </SideBarSection>
    </div>
  )
}

/**
 * An agent: a live run, or an agent that ended and keeps a ledger. The row
 * selects its records.
 */
function AgentRow({
  agent,
  place,
  launch,
  selected,
  onSelect,
}: {
  agent: PagerAgent
  place: string
  /** Who launched the terminal of the agent, and how. */
  launch?: string
  selected: boolean
  onSelect: () => void
}) {
  const Icon = !agent.run ? BotOff : agent.run.remote ? Globe : Bot
  return (
    <Tooltip>
      <TooltipTrigger
        render={<button type="button" />}
        aria-pressed={selected}
        onClick={onSelect}
        className={`grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 px-3 py-1 text-left ${row}`}
      >
        <Icon
          aria-hidden
          className={`${launch ? 'row-span-3' : 'row-span-2'} size-icon text-muted-foreground`}
        />
        <span className="truncate">{nameOf(agent.agent)}</span>
        <span className="font-mono text-xs text-muted-foreground">
          {agent.id.slice(0, 4)}
        </span>
        <span className="col-span-2 truncate text-xs text-muted-foreground">
          {agent.run ? place : `${place} · Ended`}
        </span>
        {launch && (
          <span className="col-span-2 col-start-2 truncate text-xs text-muted-foreground">
            {launch}
          </span>
        )}
      </TooltipTrigger>
      <TooltipContent
        role="tooltip"
        side="right"
        className="grid gap-1 wrap-anywhere"
      >
        <span className="font-mono">{agent.id}</span>
        <span>{place}</span>
        {launch && <span>{launch}</span>}
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * A room: the row selects its records and filters the agents, and its
 * details button opens the description and the members in a popover.
 */
function RoomRow({
  room,
  members,
  selected,
  placeOf,
  onSelect,
}: {
  room: PagerRoom
  members: PagerAgent[]
  selected: boolean
  placeOf: (agent: PagerAgent) => string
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
        <span className="flex-1 truncate">{room.id}</span>
        <span className="text-xs text-muted-foreground">
          {room.live ? (
            <>
              {members.length}
              <span className="sr-only">{` ${plural(members.length, 'member')}`}</span>
            </>
          ) : (
            'Ended'
          )}
        </span>
      </button>
      <Popover>
        <PopoverTrigger
          render={<IconButton icon={Info} label={`${room.id} details`} />}
        />
        <PopoverContent align="end">
          <PopoverHeader>
            <PopoverTitle>{room.id}</PopoverTitle>
            <PopoverDescription className="whitespace-pre-wrap select-text">
              {room.description || 'No description'}
            </PopoverDescription>
          </PopoverHeader>
          {members.length ? (
            <ul aria-label="Members" className="grid gap-1">
              {members.map((member) => (
                <li key={member.id}>
                  <span className="block">
                    {identity(member.agent, member.id)}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {placeOf(member)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">No members now</p>
          )}
        </PopoverContent>
      </Popover>
    </li>
  )
}
