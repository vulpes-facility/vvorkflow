import { Channel, invoke } from '@tauri-apps/api/core'
import { z } from 'zod'
import {
  hello,
  openStream,
  Recovery,
  routeStream,
  SessionHub,
  unreachable,
  WorktreeWatch,
  WorkspaceWatch,
  welcomeSchema,
  type RecoveryPart,
  type Welcome,
} from '@/shared/api'

const pc = z.object({
  name: z.string(),
  address: z.string(),
  id: z.string(),
})
const code = z.object({ code: z.string().regex(/^\d{4} \d{4}$/) })
export type Computer = z.infer<typeof pc>

export async function computers() {
  return pc.array().parse(await invoke('pc_list'))
}
export async function pair(
  attempt: string,
  name: string,
  address: string,
  show: (code: string) => void,
) {
  const channel = new Channel<unknown>()
  channel.onmessage = (value) => show(code.parse(value).code)
  return pc.parse(await invoke('pc_pair', { attempt, name, address, channel }))
}
export async function decide(attempt: string, approve: boolean) {
  z.null().parse(await invoke('pc_decide', { attempt, approve }))
}
/** Forgets a PC with its local workspace backups. */
export function forget(id: string) {
  return invoke<void>('pc_forget', { id })
}
/** The unsaved drafts that forgetting a PC deletes. Deletes nothing. */
export async function draftCount(id: string) {
  return z
    .number()
    .int()
    .nonnegative()
    .parse(await invoke('pc_drafts', { id }))
}
export interface CopyTarget {
  id: string
  workspace: string
  worktree: string
  path: string
}
export function checkCopy(target: CopyTarget) {
  return invoke<void>('pc_check_copy', { target })
}
export function openCopy(target: CopyTarget, attempt: string) {
  return invoke<void>('pc_open_copy', { target, attempt })
}
export function cancelCopy(attempt: string) {
  return invoke<void>('pc_cancel_copy', { attempt })
}
export function disconnect() {
  return invoke<void>('pc_disconnect')
}
/**
 * Opens the connection to the PC again, which ends the earlier one with
 * `connection.closed`. The probe of the recovery then tells the result, so
 * the answer of the app core here is not read.
 */
export function resume() {
  invoke('pc_resume').catch(() => {})
}

/** What the last probe found: the answer of the PC, or its refusal. */
export interface LinkState {
  readonly welcome: Welcome
  /** The refusal of the last probe, such as for a revoked trust. */
  readonly refused?: unknown
}

/**
 * The link to the PC. `hello` is the probe of the one recovery, as it is the
 * check of the connection of the app, and the link keeps its answer, so that
 * the page reads the permissions and a refusal of the PC in one place.
 */
class Link implements RecoveryPart {
  private state: LinkState
  private readonly listeners = new Set<() => void>()
  private readonly restorers = new Set<() => void>()

  constructor(welcome: Welcome) {
    this.state = { welcome }
  }

  /** For `useSyncExternalStore`: tells each change of the state. */
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  snapshot = () => this.state

  /**
   * Calls `restore` after each probe that reaches the PC.
   *
   * @returns The end of the subscription.
   */
  onRestored = (restore: () => void) => {
    this.restorers.add(restore)
    return () => {
      this.restorers.delete(restore)
    }
  }

  /** The probe of the recovery. A probe that cannot reach the PC clears a refusal. */
  probe = async () => {
    try {
      this.set({ welcome: await hello() })
    } catch (error) {
      if (!unreachable(error))
        this.set({ welcome: this.state.welcome, refused: error })
      else if (this.state.refused !== undefined)
        this.set({ welcome: this.state.welcome })
      throw error
    }
  }

  restored = () => {
    for (const restore of this.restorers) restore()
  }

  private set(state: LinkState) {
    this.state = state
    for (const listener of this.listeners) listener()
  }
}

export async function connect(computer: Computer) {
  const reply = await invoke('pc_connect', { id: computer.id })
  const hub = new SessionHub()
  const watch = new WorktreeWatch()
  const workspaceWatch = new WorkspaceWatch()
  try {
    const link = new Link(welcomeSchema.parse(reply))
    const recovery = new Recovery(link.probe, [
      watch,
      hub,
      { restored: workspaceWatch.changed },
      link,
    ])
    await openStream(
      routeStream({
        hub,
        watch,
        recovery,
        workspaceChanged: workspaceWatch.changed,
      }),
    )
    return { computer, hub, watch, workspaceWatch, recovery, link }
  } catch (e) {
    await disconnect()
    throw e
  }
}
export type Connection = Awaited<ReturnType<typeof connect>>
