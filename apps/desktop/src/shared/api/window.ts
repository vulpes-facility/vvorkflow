import { invoke } from '@tauri-apps/api/core'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { z } from 'zod'
import { detectPlatform, type Platform } from '../lib/platform'

// Linux has two independent selections. The browser exposes only CLIPBOARD.
export async function readTerminalSelection(primary: boolean) {
  return z.string().parse(await invoke('read_terminal_selection', { primary }))
}

/** A focused remote workbench can also ask for PNG bytes from GTK. */
export async function readTerminalClipboard(): Promise<string | Blob> {
  const value = await invoke('read_terminal_selection', {
    primary: false,
    image: true,
  })
  if (value instanceof ArrayBuffer)
    return new Blob([value], { type: 'image/png' })
  return z.string().parse(value)
}

/**
 * Asks for a folder in the dialog of the system. The app core shows it, so
 * that the app does not hold the folder after the dialog.
 *
 * @returns The path of the folder, or none when the user cancels.
 */
export async function pickFolder(): Promise<string | undefined> {
  const path = z
    .string()
    .nullable()
    .parse(await invoke('pick_folder'))
  return path ?? undefined
}

/** The controls of the native window, for the custom title bar. */
export interface WindowControls {
  newWindow: () => Promise<void>
  minimize: () => void
  toggleMaximize: () => void
  close: () => void
  /**
   * Quits the app: each window asks about its unsaved edits as it closes,
   * and the app ends after the last one. The engines and their terminal
   * sessions keep running.
   */
  quit: () => void
  /**
   * Calls `listener` with the maximized state now, and again after each resize.
   *
   * @returns A function that stops the calls.
   */
  watchMaximized: (listener: (maximized: boolean) => void) => () => void
  /**
   * Calls `listener` with the full screen state now, and again after each
   * resize. On macOS, the window buttons hide in full screen.
   *
   * @returns A function that stops the calls.
   */
  watchFullscreen: (listener: (fullscreen: boolean) => void) => () => void
  /**
   * Asks `canClose` before each close of the window, from its close button
   * or from the system. The window closes when it resolves to true.
   *
   * @returns A function that stops the question.
   */
  guardClose: (canClose: () => Promise<boolean>) => () => void
}

/**
 * Calls `listener` with the payload of each event `name` that the app core
 * sends to this window. The global `listen` of `@tauri-apps/api/event` also
 * hears the events of the other windows, because Tauri gives an event for
 * one window to each listener with the target `Any`.
 *
 * @returns The end of the subscription, also before the listener is ready:
 *   no event reaches `listener` after it.
 */
export function onWindowEvent(
  name: string,
  listener: (payload: unknown) => void,
  ready?: () => void,
): () => void {
  let ended = false
  let stop: (() => void) | undefined
  void getCurrentWindow()
    // The app core can send an event after the end and before the answer
    // of the registration.
    .listen(name, ({ payload }) => {
      if (!ended) listener(payload)
    })
    .then((unlisten) => {
      if (ended) unlisten()
      else {
        stop = unlisten
        ready?.()
      }
    })
  return () => {
    ended = true
    stop?.()
  }
}

export const windowFocusEvent = 'vvorkflow-window-focus'
export const windowBlurEvent = 'vvorkflow-window-blur'

// A native window can be active while its WebView has no focused element.
let nativeFocus: boolean | undefined
export function windowHasFocus() {
  return nativeFocus ?? document.hasFocus()
}

/** Track the native focus once per window, including a start in the background. */
export function trackWindowFocus() {
  if (!isTauri()) return
  nativeFocus = false
  let initial = true
  function update(focused: boolean) {
    initial = false
    nativeFocus = focused
    window.dispatchEvent(
      new Event(focused ? windowFocusEvent : windowBlurEvent),
    )
  }
  const focus = onWindowEvent('tauri://focus', () => update(true))
  const blur = onWindowEvent('tauri://blur', () => update(false))
  // A newer event or a cleanup takes precedence over a late initial answer.
  void getCurrentWindow()
    .isFocused()
    .catch(() => document.hasFocus())
    .then((focused) => {
      if (initial) update(focused)
    })
  return () => {
    initial = false
    focus()
    blur()
    nativeFocus = undefined
  }
}

/**
 * Calls `changed` each time a window of the app shows another workspace, or
 * closes, so that a list of the workspaces reads them again.
 *
 * @returns The end of the subscription.
 */
export function onWorkspaceClaims(changed: () => void): () => void {
  return onWindowEvent('workspace-claims', () => changed())
}

/** Whether the web UI runs in a Tauri window, and not in a browser. */
export function isTauri(): boolean {
  return '__TAURI_INTERNALS__' in window
}

/**
 * Sets the title of the current window, which the taskbar and the window
 * switcher of the system show. Outside Tauri, it does nothing.
 */
export function setWindowTitle(title: string): void {
  if (isTauri())
    void getCurrentWindow()
      .setTitle(title)
      .catch(() => {})
}

/**
 * Calls `listener` with the value of `read` now, and again after each resize
 * of `window`, until the returned function stops it.
 */
function watchState(
  window: ReturnType<typeof getCurrentWindow>,
  read: () => Promise<boolean>,
  listener: (value: boolean) => void,
): () => void {
  let stopped = false
  const update = () =>
    void read().then((value) => {
      if (!stopped) listener(value)
    })
  update()
  const unlisten = window.onResized(update)
  return () => {
    stopped = true
    void unlisten.then((stop) => stop())
  }
}

/**
 * Makes the controls of the current Tauri window.
 *
 * @returns The controls, or `undefined` when the web UI runs in a browser.
 */
export function currentWindowControls(): WindowControls | undefined {
  if (!isTauri()) return undefined
  const window = getCurrentWindow()
  return {
    newWindow: () => invoke<void>('new_window'),
    minimize: () => void window.minimize(),
    toggleMaximize: () => void window.toggleMaximize(),
    close: () => void window.close(),
    quit: () => void invoke('quit_app'),
    guardClose: (canClose) => {
      const unlisten = window.onCloseRequested(async (event) => {
        if (await canClose()) return
        event.preventDefault()
        // A Quit stops at the window that stays.
        void invoke('cancel_quit').catch(() => {})
      })
      return () => void unlisten.then((stop) => stop())
    },
    watchMaximized: (listener) =>
      watchState(window, () => window.isMaximized(), listener),
    watchFullscreen: (listener) =>
      watchState(window, () => window.isFullscreen(), listener),
  }
}

/** A drag of files from the system over this window, in CSS pixels of the page. */
export type SystemFileDrag =
  | { type: 'enter'; paths: string[]; x: number; y: number }
  | { type: 'over'; x: number; y: number }
  | { type: 'drop'; paths: string[]; x: number; y: number }
  | { type: 'transfer'; token: string; x: number; y: number }
  | { type: 'leave' }

/**
 * Wry gives Tauri Win32 client pixels, AppKit points or GTK widget
 * coordinates. Tauri labels all three as physical without converting them.
 * Only the Windows point still includes the display scale. The pixel ratio
 * also includes the current page zoom.
 */
export function fileDropPoint(
  position: { x: number; y: number },
  platform: Platform,
  scale: number,
  pixelRatio: number,
) {
  const ratio = platform === 'windows' ? pixelRatio : pixelRatio / scale
  return { x: position.x / ratio, y: position.y / ratio }
}

/**
 * Calls `listener` with each drag in CSS pixels of the current webview.
 *
 * @returns The end of the calls, also before the listener is ready.
 */
export function watchFileDrop(
  listener: (drag: SystemFileDrag) => void,
  remote = false,
): () => void {
  let ended = false
  let stop: (() => void) | undefined
  const platform = detectPlatform(navigator.userAgent)
  let scale: number | undefined
  // Keep IPC out of drag motion. A scale change takes precedence over a
  // late initial read when the user moves a window between displays.
  const current = getCurrentWindow()
  let stopScale: (() => void) | undefined
  if (platform !== 'windows')
    void current
      .onScaleChanged(({ payload }) => {
        scale = payload.scaleFactor
      })
      .then(async (unlisten) => {
        if (ended) return unlisten()
        stopScale = unlisten
        const initial = await current.scaleFactor()
        scale ??= initial
      })
      .catch(() => {
        // The window can close during either request.
      })
  const point = (position: { x: number; y: number }) => {
    const ratio = window.devicePixelRatio || 1
    return fileDropPoint(position, platform, scale ?? ratio, ratio)
  }
  const stopRemote = remote
    ? onWindowEvent('explorer-transfer-drop', (payload) => {
        const result = transferDrop.safeParse(payload)
        if (!result.success) return
        listener({
          type: 'transfer',
          token: result.data.token,
          ...point(result.data),
        })
      })
    : undefined
  void getCurrentWebview()
    .onDragDropEvent(({ payload }) => {
      if (ended) return
      if (payload.type === 'leave') return listener({ type: 'leave' })
      if (remote && payload.type === 'drop') return
      const { x, y } = point(payload.position)
      listener(
        payload.type === 'over'
          ? { type: 'over', x, y }
          : { type: payload.type, paths: remote ? [] : payload.paths, x, y },
      )
    })
    .then((unlisten) => {
      if (ended) unlisten()
      else stop = unlisten
    })
  return () => {
    ended = true
    stop?.()
    stopScale?.()
    stopRemote?.()
  }
}

const transferDrop = z.object({
  token: z.string(),
  x: z.number(),
  y: z.number(),
})

const droppedPath = z.object({
  path: z.string(),
  real: z.string(),
  kind: z.enum(['file', 'folder']),
})

/** A dropped path, its real path, and its kind, from the app core. */
export type DroppedPath = z.infer<typeof droppedPath>

/** Only a drop on a copy target keeps its paths for the question. */
export async function inspectDroppedPaths(paths: string[], forCopy: boolean) {
  return droppedPath
    .array()
    .parse(await invoke('inspect_dropped_paths', { paths, forCopy }))
}

/**
 * Copies dropped paths into a folder of an open worktree of the local engine
 * of this window. A null destination cancels the copy.
 */
export function importDroppedEntries(
  sources: string[],
  destination: { worktree: string; path: string } | null,
) {
  return invoke<void>('import_dropped_entries', { sources, destination })
}
