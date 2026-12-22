import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deviceAccess } from '../src/shared/api/access.ts'
import { onPageNavigated } from '../src/shared/api/browser.ts'
import { onMenuCommand } from '../src/shared/api/menu.ts'
import { onWindowEvent } from '../src/shared/api/window.ts'

// The events that the app core sends to one window (`menu.rs`, `browser.rs`,
// `access.rs`). A fake of the event system of Tauri 2 delivers them as
// `emit_to` with a label does: to each listener whose target is `Any`, and
// to each listener whose target has that label.
interface Target {
  kind: string
  label?: string
}

interface Listener {
  event: string
  target: Target
  handler: (event: { event: string; id: number; payload: unknown }) => void
}

let listeners: Listener[] = []
let callbacks = new Map<number, Listener['handler']>()
let currentWindow = 'main'
/** While set, a registration answers only when it resolves. */
let held: Promise<void> | undefined
let unlistened = 0

function emitTo(label: string, event: string, payload: unknown) {
  for (const listener of listeners)
    if (
      listener.event === event &&
      (listener.target.kind === 'Any' || listener.target.label === label)
    )
      listener.handler({ event, id: 0, payload })
}

beforeEach(() => {
  listeners = []
  callbacks = new Map()
  held = undefined
  unlistened = 0
  vi.stubGlobal('window', {
    __TAURI_INTERNALS__: {
      metadata: {
        get currentWindow() {
          return { label: currentWindow }
        },
        get currentWebview() {
          return { windowLabel: currentWindow, label: currentWindow }
        },
      },
      transformCallback: (handler: Listener['handler']) => {
        const id = callbacks.size + 1
        callbacks.set(id, handler)
        return id
      },
      invoke: (command: string, args: Record<string, unknown>) => {
        if (command === 'plugin:event|unlisten') unlistened += 1
        if (command !== 'plugin:event|listen') return Promise.resolve()
        // The app core registers the listener before its answer arrives.
        listeners.push({
          event: args.event as string,
          target: args.target as Target,
          handler: callbacks.get(args.handler as number)!,
        })
        const id = listeners.length
        return held ? held.then(() => id) : Promise.resolve(id)
      },
    },
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** Subscribes in the web UI of the window `label`. */
async function inWindow<T>(label: string, subscribe: () => T): Promise<T> {
  currentWindow = label
  const subscription = subscribe()
  await Promise.resolve()
  await Promise.resolve()
  return subscription
}

describe('an event of the app core to one window', () => {
  it.each([
    {
      name: 'menu-command',
      payload: 'new-browser-tab',
      subscribe: (heard: unknown[]) => onMenuCommand((id) => heard.push(id)),
    },
    {
      name: 'browser-navigated',
      payload: { id: 'b-1', url: 'https://example.com/' },
      subscribe: (heard: unknown[]) =>
        onPageNavigated((id, url) => heard.push([id, url])),
    },
    {
      name: 'peers-changed',
      payload: null,
      subscribe: (heard: unknown[]) =>
        deviceAccess.subscribe!(() => heard.push('changed')),
    },
  ])('$name reaches only that window', async ({ name, payload, subscribe }) => {
    const first: unknown[] = []
    const second: unknown[] = []
    await inWindow('main', () => subscribe(first))
    await inWindow('window-2', () => subscribe(second))

    emitTo('window-2', name, payload)

    expect(first).toEqual([])
    expect(second).toHaveLength(1)
  })
})

describe('the end of a subscription to a window event', () => {
  it('forwards no event after the end, also before the registration answers, and stops the listener once', async () => {
    let answer!: () => void
    held = new Promise((resolve) => {
      answer = resolve
    })
    const heard: unknown[] = []
    const stop = await inWindow('main', () =>
      onWindowEvent('menu-command', (payload) => heard.push(payload)),
    )

    stop()
    emitTo('main', 'menu-command', 'close-tab')
    expect(heard).toEqual([])

    answer()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(unlistened).toBe(1)
  })
})
