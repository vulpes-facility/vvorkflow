import { Channel, invoke } from '@tauri-apps/api/core'
import { z } from 'zod'
import presets from '../../../../../crates/vvorkflow-protocol/pairing-presets.json'
import { onWindowEvent } from './window'

const permission = z.enum([
  'mail',
  'files.read',
  'files.write',
  'terminal',
  'admin',
])
/** Local choices shared with the CLI. The pairing protocol only receives the edited list. */
export const pairingPresets = z
  .array(
    z.object({
      label: z.string(),
      peer: z.array(permission),
      client: z.array(permission).optional(),
    }),
  )
  .parse(Object.values(presets))

const state = z.object({
  managed: z.boolean(),
  enabled: z.boolean().nullish(),
  retrying: z.boolean().optional(),
  peers: z.boolean().default(false),
  preferredAddress: z.string().nullish(),
  version: z.string().nullish(),
  buildLabel: z.string().nullish(),
  mail: z
    .object({ active: z.boolean(), connected: z.array(z.string()) })
    .nullish(),
  address: z.string().nullable(),
  addresses: z.array(z.string()),
  problem: z.string().nullable(),
  devices: z.array(
    z.object({
      id: z.string(),
      clientOnly: z.boolean().optional(),
      name: z.string(),
      address: z.string().nullish(),
      permissions: z.array(permission),
    }),
  ),
})
const prompt = z.object({
  clientOnly: z.boolean().optional(),
  address: z.string(),
  code: z.string().regex(/^\d{4} \d{4}$/),
})
export type Permission = z.infer<typeof permission>
export type AccessState = z.infer<typeof state>
export type PairPrompt = z.infer<typeof prompt>
export type PairTarget = { name: string; address: string }
type Action =
  | { action: 'read' }
  | { action: 'bind'; address: string | null }
  | { action: 'forget'; id: string }
  | { action: 'update'; id: string; permissions: Permission[] }
  | { action: 'route'; id: string; address: string }

export interface DeviceAccess {
  subscribe?: (changed: () => void) => () => void
  change: (action: Action) => Promise<AccessState>
  pair: (
    id: string,
    target: PairTarget | null,
    show: (prompt: PairPrompt) => void,
  ) => Promise<void>
  decide: (id: string, permissions: Permission[] | null) => Promise<void>
}

const shareStatus = z.enum(['shared', 'hidden', 'notShared'])
const sharingState = z.object({
  problem: z.string().nullable(),
  workspaces: z.array(
    z.object({
      key: z.string(),
      name: z.string(),
      file: z.string().nullish(),
      status: shareStatus,
    }),
  ),
})
/** What the other devices see of a recent workspace of the local engine. */
export type ShareStatus = z.infer<typeof shareStatus>
export type SharingState = z.infer<typeof sharingState>
export type SharingAction =
  | { action: 'readSharing' }
  | { action: 'hideWorkspace'; key: string }
  | { action: 'showWorkspace'; key: string }
  | { action: 'shareWorkspace'; key: string }
  | { action: 'resetHidden' }

/**
 * What the local engine shares with the other devices
 * (docs/architecture/peers.md, "Shared workspaces"). Each window hears of a
 * change.
 */
export interface LocalSharing {
  subscribe?: (changed: () => void) => () => void
  change: (action: SharingAction) => Promise<SharingState>
}

export const localSharing: LocalSharing = {
  subscribe: (changed) => onWindowEvent('sharing-changed', () => changed()),
  change: async (action) =>
    sharingState.parse(await invoke('local_sharing', { action })),
}

/**
 * Reads what the local engine shares, only while it runs: a local engine
 * that does not run gives an error and does not start, so that a read of the
 * Workspaces view keeps its idle stop.
 */
export async function readRunningSharing(): Promise<SharingState> {
  return sharingState.parse(
    await invoke('local_sharing', {
      action: { action: 'readSharing' },
      start: false,
    }),
  )
}

export const deviceAccess: DeviceAccess = {
  subscribe: (changed) => onWindowEvent('peers-changed', () => changed()),
  change: async (action) =>
    state.parse(await invoke('local_access', { action })),
  pair: async (id, target, show) => {
    const channel = new Channel<unknown>()
    channel.onmessage = (value) => show(prompt.parse(value))
    await invoke('pair_device', { id, target, channel })
  },
  decide: async (id, permissions) => {
    z.null().parse(await invoke('pairing_decision', { id, permissions }))
  },
}
