import type {
  clearMailHistory,
  MailHistoryTarget,
  readMail,
  readMailHistory,
} from '@/shared/api'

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
