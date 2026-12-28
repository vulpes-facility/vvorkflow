import { useEffect } from 'react'
import type { Menu, MenuItem } from '@/shared/api'
import { formatShortcut } from '@/shared/lib'
import {
  commandTable,
  menuEntries,
  type CommandContext,
  type MenuFocus,
} from './command-table'
import { menusFor, type MenuBarSource } from './menus'
import type { Notice } from './notices'
import { useWorkbenchCommands } from './use-workbench-commands'

/** What the commands of the window read besides their context. */
export interface CommandTableInputs {
  context: CommandContext
  /** No command runs, as while a project goes or the app updates. */
  blocked: boolean
  /** The active panel: a change drops a delayed request. */
  panel: unknown
  /** The workspace: a change drops a delayed request. */
  workspace: unknown
  /** The items of Open recent. */
  recent: MenuItem[]
  focus: MenuFocus
  /** The menu bar of the system, as on macOS. */
  menuBar?: MenuBarSource
}

/**
 * The commands of the window: their table, their keys, the menus of the
 * window and of the system, and the notice of a chord that waits for its
 * second key.
 */
export function useCommandTable({
  context,
  blocked,
  panel,
  workspace,
  recent,
  focus,
  menuBar,
}: CommandTableInputs) {
  const { platform, hotkeys } = context
  const table = commandTable(context)
  const { commands, runCommand, runMenuCommand, action, waiting } =
    useWorkbenchCommands(platform, table, blocked, panel, workspace, hotkeys)
  const menus = menusFor(platform, menuEntries(platform, table, focus), {
    'open-recent': recent,
  })
  // The menus change only when their text does, so each focus of the window
  // shows the same menus again with no new parse.
  const menusKey = JSON.stringify(menus)
  useEffect(() => {
    if (!menuBar) return
    const shownMenus = JSON.parse(menusKey) as Menu[]
    const update = () => menuBar.set(shownMenus)
    update()
    window.addEventListener('focus', update)
    return () => window.removeEventListener('focus', update)
  }, [menuBar, menusKey])
  useEffect(() => menuBar?.subscribe(runMenuCommand), [menuBar, runMenuCommand])
  // The first press of a chord waits for the second one, as in VS Code.
  const chordNotice: Notice | undefined =
    waiting === undefined
      ? undefined
      : {
          source: 'Window',
          message: `${formatShortcut(waiting, platform)} was pressed. Press the second key of the shortcut, or Escape.`,
          tone: 'info',
          level: 'action',
        }
  return { table, commands, runCommand, action, menus, chordNotice }
}
