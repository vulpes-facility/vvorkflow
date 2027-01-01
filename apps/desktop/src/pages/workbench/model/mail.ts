import { queryOptions, skipToken } from '@tanstack/react-query'
import type { PagerAgentGrouping } from './settings'
import { workspaceName } from './switch-progress'
import { baseKeys, engineKeys } from './query-keys'
import type {
  clearMailHistory,
  MailHistoryTarget,
  readMail,
  readMailHistory,
} from '@/shared/api'
import { absoluteName, errorText } from '@/shared/lib'

export type MailSnapshot = Awaited<ReturnType<typeof readMail>>
export type MailRun = MailSnapshot['runs'][number]
export type MailHistory = Awaited<ReturnType<typeof readMailHistory>>
export type MailRecord = MailHistory['records'][number]
export type MailParty = MailRecord['from']
export type { MailHistoryTarget }

/**
 * The live state of the engine and its history (docs/architecture/workbench.md,
 * "Pager view"): the runs and the rooms now, and the records of each agent and
 * room for the audit of the owner.
 */
export interface MailSource {
  read: typeof readMail
  history: typeof readMailHistory
  clear: typeof clearMailHistory
  subscribe: (changed: () => void) => () => void
}

/** Only Pager can choose an engine independent of the workspace. */
export interface PagerSources {
  engines: () => Promise<string[]>
  subscribe: (changed: () => void) => () => void
  source: (id: string | null) => MailSource
}

export const pagerEnginesQuery = (sources: PagerSources | undefined) =>
  queryOptions({
    queryKey: baseKeys.pagerEngines,
    queryFn: sources?.engines ?? skipToken,
    retry: false,
    gcTime: 0,
  })

export interface PagerRead {
  snapshot: MailSnapshot
  index?: MailHistory
  /** Why the engine could not give a history index. */
  unavailable: string
}

/** Reads the live state of the Pager and its history index. */
async function readPager(source: MailSource): Promise<PagerRead> {
  const [snapshot, index] = await Promise.all([
    source.read(),
    source.history({}).then(
      (index) => ({ index, unavailable: '' }),
      (error: unknown) => ({ index: undefined, unavailable: errorText(error) }),
    ),
  ])
  return { snapshot, ...index }
}

/**
 * The live state of the Pager of the engine `engine` in `workspace`, with
 * its history index; without `source`, nothing is read. A change reads it
 * again, and stops a read that started before the change, so that two
 * answers never race. It leaves the cache with the scope that it shows.
 */
export const pagerQuery = (
  engine: string,
  workspace: string | undefined,
  source: MailSource | undefined,
) =>
  queryOptions({
    queryKey: engineKeys.pager(engine, workspace),
    queryFn: source ? () => readPager(source) : skipToken,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })

/** The navigation and the editor panel share one state in each window. */
export interface PagerState {
  scope: string
  source?: MailSource
  engine: string | null
  engines: { id: string; name: string }[]
  choose: (id: string | null) => void
  engineName: string
  workspace?: string
  current: string
  read?: PagerRead
  problem: string
  retry: () => void
  revision: number
  rooms: PagerRoom[]
  agents: PagerAgent[]
  target?: MailHistoryTarget
  room?: PagerRoom
  agent?: PagerAgent
  select: (target?: MailHistoryTarget) => void
  filter: string
  setFilter: (name: string) => void
  visible: boolean
  setVisible: (visible: boolean) => void
}

/** An agent of the Pager: a live run, a ledger in the history, or both. */
export interface PagerAgent {
  id: string
  agent: MailRun['agent'] | null
  run?: MailRun
  /** The workspace of the ledger, for an agent that ended. */
  workspace?: string
  /** The changes of its ledger that the engine could not save. */
  unsaved: number
}

/** A room of the Pager: a live room, a room log in the history, or both. */
export interface PagerRoom {
  id: string
  description: string
  members: string[]
  live: boolean
  /** The changes of its room log that the engine could not save. */
  unsaved: number
}

/** The count of each ledger or room log of the index, by its ID. */
const unsavedOf = (shards: { id: string; unsaved: number }[] = []) => {
  const counts = new Map(shards.map(({ id, unsaved }) => [id, unsaved]))
  return (id: string) => counts.get(id) ?? 0
}

/** The live runs first, then the agents that ended but keep a ledger. */
export function pagerAgents(
  snapshot: MailSnapshot,
  index?: MailHistory,
): PagerAgent[] {
  const live = new Set(snapshot.runs.map((run) => run.id))
  const unsaved = unsavedOf(index?.agents)
  return [
    ...snapshot.runs.map((run) => ({
      id: run.id,
      agent: run.agent,
      run,
      unsaved: unsaved(run.id),
    })),
    ...(index?.agents ?? [])
      .filter((ledger) => !live.has(ledger.id))
      .map((ledger) => ({
        id: ledger.id,
        agent: ledger.agent ?? null,
        workspace: ledger.workspace,
        unsaved: ledger.unsaved,
      })),
  ]
}

/** The live rooms first, then the rooms that ended but keep a room log. */
export function pagerRooms(
  snapshot: MailSnapshot,
  index?: MailHistory,
): PagerRoom[] {
  const rooms = snapshot.rooms ?? []
  const live = new Set(rooms.map((room) => room.id))
  const unsaved = unsavedOf(index?.rooms)
  return [
    ...rooms.map((room) => ({
      ...room,
      live: true,
      unsaved: unsaved(room.id),
    })),
    ...(index?.rooms ?? [])
      .filter((log) => !live.has(log.id))
      .map((log) => ({
        id: log.id,
        description: '',
        members: [],
        live: false,
        unsaved: log.unsaved,
      })),
  ]
}

const names = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity' }
const platforms: Record<string, string> = {
  windows: 'Windows',
  macos: 'macOS',
  linux: 'Linux',
}

/** The name of a harness. A ledger of an earlier engine can lack it. */
export function nameOf(agent: MailRun['agent'] | null | undefined) {
  return agent ? names[agent] : 'Agent'
}

export function machineOf(run: MailRun, current: string) {
  const peer = run.remote
  return peer
    ? peer.machine ||
        (platforms[peer.platform] ?? peer.platform) +
          ' ' +
          peer.engine.slice(0, 4)
    : current
}

interface AgentGroup {
  key: string
  title: string
  agents: PagerAgent[]
}

/** The engine sends only a workspace label, up to 128 characters (mailbox/activity.rs). */
export function agentGroups(
  agents: PagerAgent[],
  grouping: PagerAgentGrouping,
  filter: string,
  workspace: string,
  machine: string,
): AgentGroup[] {
  const label = Array.from(absoluteName(workspace)).slice(0, 128).join('')
  const query = filter.trim().toLowerCase()
  const groups = new Map<string, AgentGroup>()
  const ended: PagerAgent[] = []
  let first: string | undefined
  for (const agent of agents) {
    if (!nameOf(agent.agent).toLowerCase().includes(query)) continue
    const run = agent.run
    if (!run) {
      ended.push(agent)
      continue
    }
    const engine = run.remote?.engine ?? null
    const name = run.remote?.workspace ?? run.workspace ?? label
    const host = machineOf(run, machine)
    const key =
      grouping === 'none'
        ? 'live'
        : JSON.stringify([engine, grouping === 'workspace' ? name : null])
    if (grouping === 'workspace' && !run.remote && name === label) first = key
    let group = groups.get(key)
    if (!group) {
      const title =
        grouping === 'none'
          ? ''
          : grouping === 'machine'
            ? host
            : workspaceName(name) || 'Workspace'
      group = { key, title, agents: [] }
      groups.set(key, group)
    }
    group.agents.push(agent)
  }
  const result = [...groups.values()]
  const seen = new Set<string>()
  const shared = new Set<string>()
  for (const { title } of result) {
    if (seen.has(title)) shared.add(title)
    seen.add(title)
  }
  for (const group of result) {
    const run = group.agents[0].run!
    if (shared.has(group.title)) {
      if (grouping === 'workspace')
        group.title += ' · ' + machineOf(run, machine)
      if (run.remote) group.title += ' · ' + run.remote.engine.slice(0, 4)
    }
  }
  result.sort(
    (a, b) =>
      Number(b.key === first) - Number(a.key === first) ||
      a.title.localeCompare(b.title),
  )
  if (ended.length) result.push({ key: 'ended', title: 'Ended', agents: ended })
  return result
}

/**
 * The state of the deliveries of a message, worst first: a recipient that
 * did not get it, a receipt that is pending, a recipient that has not
 * acknowledged it, or each recipient acknowledged it.
 */
export type DeliveryState = 'failed' | 'pending' | 'delivered' | 'acknowledged'

export function deliveryState(record: MailRecord): DeliveryState {
  const states = record.to.map(({ delivery, ackedMs }) =>
    delivery === 'pending'
      ? 'pending'
      : delivery !== 'accepted' && delivery !== 'duplicate'
        ? 'failed'
        : ackedMs == null
          ? 'delivered'
          : 'acknowledged',
  )
  for (const state of ['failed', 'pending', 'delivered'] as const)
    if (states.includes(state)) return state
  return 'acknowledged'
}
