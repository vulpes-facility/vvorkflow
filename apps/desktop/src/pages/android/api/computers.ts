import { Channel, invoke } from '@tauri-apps/api/core'
import { z } from 'zod'
import {
  hello,
  openStream,
  Recovery,
  routeStream,
  SessionHub,
  WorktreeWatch,
  WorkspaceWatch,
  welcomeSchema,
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
export function decide(attempt: string, approve: boolean) {
  return invoke<void>('pc_decide', { attempt, approve })
}
/** Forgets a PC with its local workspace backups. */
export function forget(id: string) {
  return invoke<void>('pc_forget', { id })
}
/** The unsaved drafts that forgetting a PC deletes. Deletes nothing. */
export function draftCount(id: string) {
  return invoke<number>('pc_drafts', { id })
}
export function disconnect() {
  return invoke<void>('pc_disconnect')
}
export async function resume() {
  return welcomeSchema.parse(await invoke('pc_resume'))
}

export async function connect(computer: Computer) {
  const reply = await invoke('pc_connect', { id: computer.id })
  const hub = new SessionHub()
  const watch = new WorktreeWatch()
  const workspaceWatch = new WorkspaceWatch()
  // `hello` is the probe, as it is the check of the connection of the app.
  const recovery = new Recovery(hello, [
    watch,
    hub,
    { restored: workspaceWatch.changed },
  ])
  const route = routeStream({
    hub,
    watch,
    recovery,
    workspaceChanged: workspaceWatch.changed,
  })
  const events = new EventTarget()
  try {
    const welcome = welcomeSchema.parse(reply)
    await openStream((message) => {
      if ('event' in message && message.event.event === 'connection.closed')
        events.dispatchEvent(new Event('closed'))
      route(message)
    })
    return { computer, hub, watch, workspaceWatch, events, welcome }
  } catch (e) {
    await disconnect()
    throw e
  }
}
export type Connection = Awaited<ReturnType<typeof connect>>
