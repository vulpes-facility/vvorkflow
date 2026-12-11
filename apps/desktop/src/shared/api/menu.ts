import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

/** An edit action of the system, on the element of the focus. */
export type EditAction =
  'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll'

/** An item of the menu of macOS that the system gives. */
export type SystemItem =
  | 'about'
  | 'services'
  | 'hide'
  | 'hideOthers'
  | 'showAll'
  | 'quit'
  | 'minimize'
  | 'zoom'
  | 'fullscreen'

/** An item of a menu, with its state. */
export type MenuItem =
  | {
      kind: 'command'
      id: string
      name: string
      /** The shortcut, such as `mod+shift+t`. */
      shortcut?: string
      enabled: boolean
    }
  | { kind: 'edit'; action: EditAction; name: string }
  | { kind: 'system'; item: SystemItem }
  | { kind: 'separator' }

export interface Menu {
  label: string
  items: MenuItem[]
}

/** Gives the app core the menus, from which it builds the menu bar of macOS. */
export function setMenus(menus: Menu[]): Promise<void> {
  return invoke('set_menus', { menus })
}

/**
 * Calls `listener` with the id of the command of each item that the user
 * chooses in the menu bar of macOS.
 *
 * @returns The end of the subscription, also before the listener is ready.
 */
export function onMenuCommand(listener: (id: string) => void): () => void {
  let ended = false
  let stop: (() => void) | undefined
  void listen<string>('menu-command', ({ payload }) => {
    if (typeof payload === 'string') listener(payload)
  }).then((unlisten) => {
    if (ended) unlisten()
    else stop = unlisten
  })
  return () => {
    ended = true
    stop?.()
  }
}
