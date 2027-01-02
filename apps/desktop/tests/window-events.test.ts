import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appSettings } from '../src/pages/workbench/api/app-settings.ts'
import { deviceAccess } from '../src/shared/api/access.ts'
import { onPageNavigated } from '../src/shared/api/browser.ts'
import { onMenuCommand } from '../src/shared/api/menu.ts'
import {
  fileDropPoint,
  onWindowEvent,
  trackWindowFocus,
  watchFileDrop,
  windowBlurEvent,
  windowFocusEvent,
  windowHasFocus,
} from '../src/shared/api/window.ts'

// The events that the app core sends to one window (`menu.rs`, `browser.rs`,
// `access.rs`, `workbenches.rs`). A fake of the event system of Tauri 2 delivers them as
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
const readFocus = vi.fn(async () => false)
const readScale = vi.fn(async () => 1)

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
  readScale.mockClear()
  vi.stubGlobal('window', {
    dispatchEvent: vi.fn(),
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
        if (command === 'plugin:window|is_focused') return readFocus()
        if (command === 'plugin:window|scale_factor') return readScale()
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
      name: 'settings-changed',
      payload: null,
      subscribe: (heard: unknown[]) =>
        appSettings.subscribe!(() => heard.push('changed')),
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

describe('native window focus', () => {
  it('keeps background windows inactive until their own focus event', async () => {
    const stop = await inWindow('main', trackWindowFocus)
    expect(windowHasFocus()).toBe(false)
    emitTo('window-2', 'tauri://focus', null)
    expect(windowHasFocus()).toBe(false)
    emitTo('main', 'tauri://focus', null)
    expect(windowHasFocus()).toBe(true)
    expect(window.dispatchEvent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: windowFocusEvent }),
    )
    emitTo('window-2', 'tauri://blur', null)
    expect(windowHasFocus()).toBe(true)
    emitTo('main', 'tauri://blur', null)
    expect(windowHasFocus()).toBe(false)
    expect(window.dispatchEvent).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ type: windowBlurEvent }),
    )
    stop?.()
    emitTo('main', 'tauri://focus', null)
    emitTo('main', 'tauri://blur', null)
    expect(window.dispatchEvent).toHaveBeenCalledTimes(2)
  })

  it('ignores an earlier focus reading that arrives after a blur', async () => {
    let resolve!: (active: boolean) => void
    readFocus.mockReturnValueOnce(
      new Promise((answer) => {
        resolve = answer
      }),
    )
    const stop = await inWindow('main', trackWindowFocus)
    emitTo('main', 'tauri://blur', null)
    resolve(true)
    await new Promise((done) => setTimeout(done, 0))
    expect(windowHasFocus()).toBe(false)
    expect(window.dispatchEvent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: windowBlurEvent }),
    )
    stop?.()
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

describe('file drops in CSS pixels', () => {
  it.each([1, 1.25, 1.5, 2])(
    'hits the same row at display scale %s',
    (scale) => {
      const row = { x: 200, y: 136 }
      const pixels = { x: row.x * scale, y: row.y * scale }
      expect(fileDropPoint(pixels, 'windows', scale, scale)).toEqual(row)
      expect(fileDropPoint(row, 'macos', scale, scale)).toEqual(row)
      expect(fileDropPoint(row, 'linux', scale, scale)).toEqual(row)
    },
  )

  it.each([false, true])(
    'waits for the scale listener before reading the display scale (stopped %s)',
    async (stopped) => {
      vi.stubGlobal('navigator', { userAgent: 'Macintosh' })
      let answer!: () => void
      held = new Promise((resolve) => {
        answer = resolve
      })
      const stop = watchFileDrop(() => {})
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(readScale).not.toHaveBeenCalled()
      if (stopped) stop()
      answer()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(readScale).toHaveBeenCalledTimes(stopped ? 0 : 1)
      if (!stopped) stop()
      expect(unlistened).toBe(5)
    },
  )

  it('uses a new display scale even if the initial read completes later', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Macintosh' })
    const heard: unknown[] = []
    const stop = watchFileDrop((drag) => heard.push(drag))
    emitTo(currentWindow, 'tauri://scale-change', {
      scaleFactor: 2,
      size: { width: 1600, height: 900 },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const position = { x: 250, y: 170 }
    const paths = ['/one']
    Object.assign(window, { devicePixelRatio: 2 })
    emitTo(currentWindow, 'tauri://drag-enter', { position, paths })
    Object.assign(window, { devicePixelRatio: 2.5 })
    emitTo(currentWindow, 'tauri://drag-over', { position })
    emitTo(currentWindow, 'tauri://drag-drop', { position, paths })
    emitTo(currentWindow, 'tauri://drag-leave', {})
    expect(heard).toEqual([
      { type: 'enter', x: 250, y: 170, paths },
      { type: 'over', x: 200, y: 136 },
      { type: 'drop', x: 200, y: 136, paths },
      { type: 'leave' },
    ])
    stop()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(unlistened).toBe(5)
  })

  it('keeps page zoom separate from the display scale', () => {
    const row = { x: 200, y: 136 }
    const logical = { x: 250, y: 170 }
    const pixels = { x: 500, y: 340 }
    expect(fileDropPoint(pixels, 'windows', 2, 2.5)).toEqual(row)
    expect(fileDropPoint(logical, 'macos', 2, 2.5)).toEqual(row)
    expect(fileDropPoint(logical, 'linux', 2, 2.5)).toEqual(row)
  })
})
