import { useId, type ReactNode } from 'react'
import { Bot, BotOff, Globe, Hash, Info, Check, ListFilter } from 'lucide-react'
import {
  Button,
  Input,
  MenubarMenu,
  MenubarTrigger,
  MenubarContent,
  MenubarRadioGroup,
  MenubarRadioItem,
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
import { plural } from '@/shared/lib'
import {
  agentGroups,
  nameOf,
  type MailHistoryTarget,
  type PagerAgent,
  type PagerState,
  type PagerRoom,
} from '../../model/mail'
import { SideBarSection } from '../side-bar/side-bar-section'
import { launchLine, identity, place, row, runPlace } from './mail-labels'
import type { PagerAgentGrouping } from '../../model/settings'

const groupingNames = {
  workspace: 'Workspace',
  machine: 'Machine',
  none: 'No groups',
}

export function PagerContent({
  pager,
  children,
}: {
  pager: PagerState
  children: ReactNode
}) {
  const { problem } = pager
  if (problem)
    return (
      <div className="grid gap-2 px-3 py-2 text-ui">
        <p role="alert" className="wrap-anywhere text-destructive">
          {problem}
        </p>
        <Button variant="outline" size="sm" onClick={pager.retry}>
          Retry
        </Button>
      </div>
    )
  if (!pager.read)
    return (
      <p role="status" className="px-3 py-2 text-ui text-muted-foreground">
        Loading Pager…
      </p>
    )
  return children
}

export function MailView({
  pager,
  grouping,
  onGroup,
  onOpen,
}: {
  pager: PagerState
  grouping: PagerAgentGrouping
  onGroup?: (grouping: PagerAgentGrouping) => void
  onOpen: (target: MailHistoryTarget) => void
}) {
  const { current, workspace, agents, rooms, room, agent, filter, setFilter } =
    pager
  const groupId = useId()
  if (!workspace) return null
  const placeOf = (item: PagerAgent) =>
    item.run
      ? runPlace(item.run, current, workspace)
      : place(current, item.workspace)
  const groups = agentGroups(agents, grouping, filter, workspace, current)
  const count = groups.reduce((total, group) => total + group.agents.length, 0)
  return (
    <PagerContent pager={pager}>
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
                  onSelect={() => onOpen({ kind: 'room', id: item.id })}
                />
              ))}
            </ul>
          ) : (
            <p className="px-3 text-muted-foreground">No rooms</p>
          )}
        </SideBarSection>
        <SideBarSection
          title="Agents"
          count={count}
          actions={
            <MenubarMenu>
              <MenubarTrigger
                disabled={!onGroup}
                className="size-6 p-0"
                render={
                  <IconButton label="Group agents by" icon={ListFilter} />
                }
              />
              <MenubarContent aria-label="Group agents by">
                <MenubarRadioGroup value={grouping} onValueChange={onGroup}>
                  {(['workspace', 'machine', 'none'] as const).map((value) => (
                    <MenubarRadioItem
                      closeOnClick
                      key={value}
                      value={value}
                      className="justify-between"
                    >
                      {groupingNames[value]}
                      {grouping === value && (
                        <Check aria-hidden className="size-icon" />
                      )}
                    </MenubarRadioItem>
                  ))}
                </MenubarRadioGroup>
              </MenubarContent>
            </MenubarMenu>
          }
        >
          <div className="px-3 pb-1">
            <Input
              aria-label="Filter agents by name"
              placeholder="Filter agents by name"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          </div>
          <span role="status" className="sr-only">
            {filter.trim() && `${count} ${plural(count, 'agent')}`}
          </span>
          {!count && (
            <p className="px-3 text-muted-foreground">
              {filter.trim() ? 'No matching agents' : 'No agents registered'}
            </p>
          )}
          {groups.map((group, index) => (
            <div key={group.key}>
              {group.title && (
                <h4
                  id={`${groupId}-${index}`}
                  className="truncate px-3 py-1 text-xs font-medium text-muted-foreground"
                  title={group.title}
                >
                  {group.title}
                </h4>
              )}
              {/* A list with a heading takes its name from the heading. */}
              <ul
                aria-labelledby={
                  group.title ? `${groupId}-${index}` : undefined
                }
                aria-label={group.title ? undefined : 'Live agents'}
              >
                {group.agents.map((item) => (
                  <li key={item.id}>
                    <AgentRow
                      agent={item}
                      place={placeOf(item)}
                      launch={
                        item.run &&
                        launchLine(
                          item.run,
                          agents.find(
                            (other) => other.id === item.run?.launchedBy,
                          ),
                        )
                      }
                      selected={agent?.id === item.id}
                      onSelect={() => onOpen({ kind: 'agent', id: item.id })}
                    />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </SideBarSection>
      </div>
    </PagerContent>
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
        // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- The children of the trigger are the text of the button.
        render={<button type="button" />}
        aria-current={selected || undefined}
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
 * A room: the row selects its log, and its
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
        aria-current={selected || undefined}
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
