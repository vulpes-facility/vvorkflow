import type {
  DeviceAccess,
  AccessState,
  PairTarget,
  Permission,
} from '../src/shared/api'

export function sampleAccess(add?: (target: PairTarget) => void): DeviceAccess {
  const data: AccessState = {
    managed: true,
    version: '0.8.0',
    mail: { active: true, connected: ['127.0.0.1:7878'] },
    address: null,
    addresses: ['100.64.0.2:7879', '192.168.1.2:7879'],
    problem: null,
    devices: [],
  }
  let active:
    | {
        id: string
        target: PairTarget | null
        end: (permissions: Permission[] | null) => void
      }
    | undefined
  return {
    change: async (action) => {
      if (action.action === 'bind') data.address = action.address
      if (action.action === 'update')
        data.devices = data.devices.flatMap((device) =>
          device.id !== action.id
            ? [device]
            : action.permissions.length
              ? [{ ...device, permissions: action.permissions }]
              : [],
        )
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
            if (target) add?.(target)
            else
              data.devices = [
                { id: 'f94a15c86d33884e', name: '100.64.0.8', permissions },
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
