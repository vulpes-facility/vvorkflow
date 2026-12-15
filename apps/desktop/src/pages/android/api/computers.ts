import { Channel, invoke } from '@tauri-apps/api/core'
import { z } from 'zod'
import {
  openStream,
  routeStream,
  SessionHub,
  WorktreeWatch,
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
export function forget(id: string) {
  return invoke<void>('pc_forget', { id })
}
export function disconnect() {
  return invoke<void>('pc_disconnect')
}
export function resume() {
  return invoke<void>('pc_resume')
}

export async function connect(computer: Computer) {
  await invoke('pc_connect', { id: computer.id })
  const hub = new SessionHub()
  const watch = new WorktreeWatch()
  const route = routeStream(hub, watch)
  const events = new EventTarget()
  try {
    await openStream((message) => {
      if ('event' in message && message.event.event === 'connection.closed')
        events.dispatchEvent(new Event('closed'))
      route(message)
    })
  } catch (e) {
    await disconnect()
    throw e
  }
  return { computer, hub, watch, events }
}
export type Connection = Awaited<ReturnType<typeof connect>>
