import type {
  DeviceAccess,
  AccessState,
  PairTarget,
  Permission,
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
