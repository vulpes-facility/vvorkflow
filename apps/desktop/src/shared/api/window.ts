import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'

// Linux has two independent selections. The browser exposes only CLIPBOARD.
export function readTerminalSelection(primary: boolean) {
  return invoke<string>('read_terminal_selection', { primary })
}

/** The controls of the native window, for the custom title bar. */
export interface WindowControls {
  newWindow: () => Promise<void>
  minimize: () => void
  toggleMaximize: () => void
  close: () => void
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
      else stop = unlisten
    })
  return () => {
    ended = true
    stop?.()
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
    guardClose: (canClose) => {
      const unlisten = window.onCloseRequested(async (event) => {
        if (!(await canClose())) event.preventDefault()
      })
      return () => void unlisten.then((stop) => stop())
    },
    watchMaximized: (listener) =>
      watchState(window, () => window.isMaximized(), listener),
    watchFullscreen: (listener) =>
      watchState(window, () => window.isFullscreen(), listener),
  }
}
