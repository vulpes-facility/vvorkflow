import type {
  DeviceAccess,
  AccessState,
  LocalSharing,
  PairTarget,
  Permission,
  ShareStatus,
  SharingState,
} from '../src/shared/api'

export const sampleFingerprint =
  'f94a15c86d33884e99c0535b75d7fb24574d79844256af7ef19b8f02e4c312ae'

export function sampleAccess(
  enabled: boolean | 'waiting',
  add: (target: PairTarget) => void,
  remove: (id: string) => void,
  devices: AccessState['devices'] = [],
  move: (id: string, address: string) => void = () => {},
): DeviceAccess {
  const data: AccessState = {
    managed: true,
    enabled: !!enabled,
    retrying: enabled === 'waiting',
    peers: true,
    version: '0.8.0',
    buildLabel: '0.9.0-dev.14+123abcd',
    mail:
      enabled === 'waiting'
        ? { active: false, connected: [] }
        : { active: true, connected: ['127.0.0.1:7878'] },
    address: enabled === true ? '100.64.0.2:7879' : null,
    preferredAddress: enabled ? '100.64.0.2:7879' : null,
    addresses: ['100.64.0.2:7879', '192.168.1.2:7879'],
    problem:
      enabled === 'waiting'
        ? 'Another process is using 100.64.0.2:7879.'
        : null,
    devices,
  }
  let active:
    | {
        id: string
        target: PairTarget | null
        end: (permissions: Permission[] | null) => void
      }
    | undefined
  return {
    subscribe: (changed) => {
      const turnOff = () => {
        data.enabled = false
        data.address = null
        changed()
      }
      window.addEventListener('sample-connections-off', turnOff)
      return () => window.removeEventListener('sample-connections-off', turnOff)
    },
    change: async (action) => {
      if (action.action !== 'read') await window.beforeEngineChange?.()
      if (action.action === 'bind') {
        data.enabled = !!action.address
        data.retrying = false
        data.problem = null
        data.address = action.address
        if (action.address) data.preferredAddress = action.address
      }
      if (action.action === 'forget') {
        data.devices = data.devices.filter((d) => d.id !== action.id)
        remove('peer-' + action.id)
      }
      if (action.action === 'update')
        data.devices = data.devices.map((d) =>
          d.id === action.id ? { ...d, permissions: action.permissions } : d,
        )
      if (action.action === 'route') {
        const address = action.address
          .trim()
          .replace(/^wss:\/\//, '')
          .toLowerCase()
        data.devices = data.devices.map((d) =>
          d.id === action.id ? { ...d, address } : d,
        )
        move('peer-' + action.id, 'wss://' + address)
      }
      return structuredClone(data)
    },
    pair: (id, target, show) =>
      new Promise((resolve, reject) => {
        active = {
          id,
          target,
          end: (permissions) => {
            if (!permissions) {
              reject(new Error('Cancelled'))
              return
            }
            const peer = target ?? {
              name: '100.64.0.8',
              address: 'wss://100.64.0.8:7879',
            }
            add(peer)
            data.devices = [
              {
                id: sampleFingerprint,
                name: peer.name,
                address: peer.address.replace('wss://', ''),
                permissions,
              },
            ]
            resolve()
          },
        }
        show({ address: target?.address ?? '100.64.0.8', code: '8501 1934' })
      }),
    decide: async (id, permissions) => {
      if (active?.id !== id) throw new Error('Expired')
      active.end(permissions)
      active = undefined
    },
  }
}

/**
 * The shared workspaces of a sample local engine: a workspace file and a
 * project in the projects root, a hidden project, and a project outside the
 * root that the owner did not share. With `problem`, the list of the hidden
 * workspaces cannot be read, and each one is hidden.
 */
export function sampleSharing(problem?: string): LocalSharing {
  const listeners = new Set<() => void>()
  let state: SharingState = {
    problem: problem ?? null,
    workspaces: [
      {
        key: '~/projects/vvorkflow.vvorkflow-workspace',
        name: 'vvorkflow',
        file: '~/projects/vvorkflow.vvorkflow-workspace',
        status: problem ? 'hidden' : 'shared',
      },
      { key: '~/projects/atlas-api', name: 'atlas-api', status: 'shared' },
      { key: '~/projects/notes', name: 'notes', status: 'hidden' },
      {
        key: '~/code/atlas-web',
        name: 'atlas-web',
        status: problem ? 'hidden' : 'notShared',
      },
    ],
  }
  const status: Record<string, ShareStatus> = {
    hideWorkspace: 'hidden',
    showWorkspace: 'shared',
    shareWorkspace: 'shared',
  }
  return {
    subscribe: (changed) => {
      listeners.add(changed)
      return () => void listeners.delete(changed)
    },
    change: async (action) => {
      window.sharingActions = [
        ...(window.sharingActions ?? []),
        action as { action: string; key?: string },
      ]
      const held = window.sharingAnswers
      if (held) {
        const refusal = await new Promise<string | undefined>((answer) =>
          held.push(answer),
        )
        if (refusal) throw new Error(refusal)
      }
      if (action.action === 'resetHidden')
        state = {
          problem: null,
          workspaces: state.workspaces.map((workspace) => ({
            ...workspace,
            status: workspace.key.startsWith('~/projects/')
              ? 'shared'
              : 'notShared',
          })),
        }
      else if ('key' in action)
        state = {
          ...state,
          workspaces: state.workspaces.map((workspace) =>
            workspace.key === action.key
              ? { ...workspace, status: status[action.action] }
              : workspace,
          ),
        }
      return structuredClone(state)
    },
  }
}

declare global {
  interface Window {
    /** Each change that a sample sharing list got. */
    sharingActions?: ({ action: string; key?: string } | undefined)[]
    /**
     * While a test sets it, the sample sharing list holds the answer of each
     * request here, also of a read, until the test calls it: with the
     * message of a refusal, or with none to answer.
     */
    sharingAnswers?: ((refusal?: string) => void)[]
  }
}
