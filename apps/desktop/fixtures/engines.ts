import { sampleAccess, sampleFingerprint } from './access.js'
// Sample engines of the connection manager for the stories and the screen
// capture. It never goes into `src/`.
import type { AccessState } from '../src/shared/api'
import type {
  EngineList,
  EngineSource,
  RemoteEngine,
} from '../src/pages/workbench'

declare global {
  interface Window {
    /** The engine that the connection manager of the story picked. */
    pickedEngine?: string | null
    /** A test can hold or refuse a change while the dialog is open. */
    beforeEngineChange?: () => Promise<void>
  }
  interface WindowEventMap {
    /**
     * A test moves the window to another engine, by its id, while the view
     * of the test stays open.
     */
    'sample-engine': CustomEvent<string | null>
  }
}

/** One remote engine, through a local port on a build machine. */
export const sampleEngineList: EngineList = {
  engines: [{ id: '1', name: 'Build box', address: '127.0.0.1:7878' }],
  current: null,
}

/**
 * Engines in memory, with the refusals of the app core: an address that is
 * not on the loopback interface, a wrong token, and the engine in use. A
 * pick does not start the app again: it goes to `window.pickedEngine`.
 * `drafts` gives the unsaved drafts of each engine, which a removal deletes.
 */
export function sampleEngines(
  start = sampleEngineList,
  enabled: boolean | 'waiting' = true,
  devices?: AccessState['devices'],
  drafts: Record<string, number> = {},
): EngineSource {
  const list = structuredClone(start)
  const kept = { ...drafts }
  const access = sampleAccess(
    enabled,
    (target) =>
      list.engines.push({ ...target, id: 'peer-' + sampleFingerprint }),
    (id) => {
      list.engines = list.engines.filter((e) => e.id !== id)
    },
    devices,
    (id, address) => {
      list.engines = list.engines.map((e) =>
        e.id === id ? { ...e, address } : e,
      )
    },
  )
  return {
    access: {
      ...access,
      subscribe: (changed) => {
        const move = ({ detail }: CustomEvent<string | null>) => {
          list.current = detail
          changed()
        }
        window.addEventListener('sample-engine', move)
        const end = access.subscribe?.(changed)
        return () => {
          window.removeEventListener('sample-engine', move)
          end?.()
        }
      },
    },
    certificate: () => Promise.resolve('sample-public-certificate'),
    list: () => Promise.resolve(structuredClone(list)),
    add: (name, address, token) => {
      const direct = /^wss:\/\/(?:[0-9.]+|\[[0-9a-f:]+\]):\d{1,5}$/.test(
        address,
      )
      if (
        !direct &&
        !/^(127(\.\d{1,3}){3}|localhost|\[::1\]):\d{1,5}$/.test(address)
      )
        return Promise.reject(
          new Error(
            'The address must be a port on this computer, such as 127.0.0.1:7878.',
          ),
        )
      if (!direct && !/^[\w-]{32,256}$/.test(token))
        return Promise.reject(
          new Error(
            'VVORKFLOW_TOKEN must have 32 to 256 characters, each a letter, a digit, - or _.',
          ),
        )
      const engine: RemoteEngine = {
        id: String(list.engines.length + 2),
        name,
        address,
      }
      list.engines.push(engine)
      return Promise.resolve(engine)
    },
    authorize: async (id) => {
      await window.beforeEngineChange?.()
      list.unavailableCredentials = list.unavailableCredentials?.filter(
        (key) => key !== id,
      )
    },
    remove: async (id) => {
      if (list.current === id)
        throw new Error('The app uses this engine: pick another engine first.')
      await window.beforeEngineChange?.()
      delete kept[id]
      list.engines = list.engines.filter((engine) => engine.id !== id)
    },
    drafts: async (id) => kept[id] ?? 0,
    pick: async (id) => {
      await window.beforeEngineChange?.()
      list.current = id
      window.pickedEngine = id
    },
  }
}

/** Devices that cannot open a connection from this computer. */
export function incomingDevices() {
  return sampleEngines(sampleEngineList, true, [
    {
      id: sampleFingerprint,
      name: 'Studio',
      permissions: ['mail', 'files.read'],
    },
    {
      id: '17ab394c75913cebb372718acfc610ef69ceee79c6c3103324acccefb119a4e9',
      name: 'Phone',
      clientOnly: true,
      permissions: ['files.read', 'terminal'],
    },
  ])
}
