import type { EditAction, Menu, MenuItem, SystemItem } from '@/shared/api'
import type { Platform } from '@/shared/lib'
import type { Command } from './commands'

/** An item of a menu, before the window gives it its state. */
type ItemSource =
  | { command: string }
  | { submenu: string }
  | { edit: EditAction }
  | { system: SystemItem }
  | 'separator'

/** The menu bar of the system, which shows the menus of the window. */
export interface MenuBarSource {
  /** Shows the menus, again after each change of their state. */
  set: (menus: Menu[]) => void
  /**
   * Calls `run` with the id of the command of each item that the user
   * chooses.
   *
   * @returns The end of the subscription.
   */
  subscribe: (run: (id: string) => void) => () => void
}

/** A command of the window, with `run` only when the window can do it now. */
export type CommandEntry = Omit<Command, 'run'> & {
  run?: () => void
  /** The menu resolves this id, but the palette has a separate list of choices. */
  menuOnly?: boolean
}

const editItems: ItemSource[] = [
  { edit: 'undo' },
  { edit: 'redo' },
  'separator',
  { edit: 'cut' },
  { edit: 'copy' },
  { edit: 'paste' },
  { edit: 'selectAll' },
  { command: 'terminal-clear' },
  'separator',
  { command: 'find' },
  { command: 'replace' },
  { command: 'replace-in-files' },
]

const fileItems: ItemSource[] = [
  { command: 'new-window' },
  { command: 'new-text-file' },
  { command: 'new-project' },
  { command: 'quick-open' },
  { command: 'open-folder' },
  { command: 'open-workspace' },
  { submenu: 'open-recent' },
  { command: 'add-project' },
  'separator',
  { command: 'new-terminal' },
  { command: 'new-browser-tab' },
  { command: 'open-external-terminal' },
  'separator',
  { command: 'save' },
  'separator',
  { command: 'close-tab' },
  { command: 'reopen-closed-tab' },
  { command: 'close-window' },
]

const viewItems: ItemSource[] = [
  { command: 'command-palette' },
  'separator',
  { command: 'show-explorer' },
  { command: 'show-workspaces' },
  { command: 'show-search' },
  { command: 'show-source-control' },
  { command: 'show-agents' },
  { command: 'show-mail' },
  { command: 'toggle-side-bar' },
  { command: 'markdown-preview' },
  { command: 'markdown-split' },
  { command: 'language-mode' },
  { command: 'toggle-word-wrap' },
  'separator',
  { command: 'go-back' },
  { command: 'go-forward' },
  'separator',
  { command: 'split-editor-right' },
  { command: 'split-editor-down' },
  { command: 'split-editor-left' },
  { command: 'split-editor-up' },
  { command: 'focus-next-group' },
  { command: 'focus-previous-group' },
  'separator',
  { command: 'zoom-in' },
  { command: 'zoom-out' },
  { command: 'zoom-reset' },
  'separator',
  { command: 'engines' },
]

/** The menus of the window on each system (`docs/architecture.md`, "Menus"). */
function sources(platform: Platform): { label: string; items: ItemSource[] }[] {
  if (platform === 'macos')
    return [
      {
        label: 'vvorkflow',
        items: [
          { system: 'about' },
          'separator',
          { command: 'settings' },
          { command: 'check-for-updates' },
          'separator',
          { system: 'services' },
          'separator',
          { system: 'hide' },
          { system: 'hideOthers' },
          { system: 'showAll' },
          'separator',
          { system: 'quit' },
        ],
      },
      { label: 'File', items: fileItems },
      { label: 'Edit', items: editItems },
      {
        label: 'View',
        items: [...viewItems, 'separator', { system: 'fullscreen' }],
      },
      {
        label: 'Window',
        items: [
          { system: 'minimize' },
          { system: 'zoom' },
          'separator',
          { command: 'close-window' },
        ],
      },
      { label: 'Help', items: [{ command: 'keyboard-shortcuts' }] },
    ]
  return [
    {
      label: 'File',
      items: [
        ...fileItems.slice(0, -1),
        'separator',
        { command: 'settings' },
        'separator',
        { command: 'exit' },
      ],
    },
    { label: 'Edit', items: editItems },
    { label: 'View', items: viewItems },
    {
      label: 'Help',
      items: [
        { command: 'keyboard-shortcuts' },
        { command: 'check-for-updates' },
        'separator',
        { command: 'about' },
      ],
    },
  ]
}

export const editNames: Record<EditAction, string> = {
  undo: 'Undo',
  redo: 'Redo',
  cut: 'Cut',
  copy: 'Copy',
  paste: 'Paste',
  selectAll: 'Select all',
}

const editKeys: Record<EditAction, string> = {
  undo: 'mod+z',
  redo: 'mod+shift+z',
  cut: 'mod+x',
  copy: 'mod+c',
  paste: 'mod+v',
  selectAll: 'mod+a',
}

export const editShortcut = (action: EditAction, platform: Platform) =>
  action === 'redo' && platform === 'windows' ? 'mod+y' : editKeys[action]

/**
 * The menus of the window, with the state of each item from the commands
 * of the window. A command with no handler is a disabled item.
 *
 * @param commands Each command of the window, with `run` only when the
 *   window can do it now.
 */
export function menusFor(
  platform: Platform,
  commands: CommandEntry[],
  submenus: Readonly<Record<string, MenuItem[]>> = {},
): Menu[] {
  const byId = new Map(commands.map((command) => [command.id, command]))
  return sources(platform).map(({ label, items }) => ({
    label,
    items: items.flatMap((source): MenuItem[] => {
      if (source === 'separator') return [{ kind: 'separator' }]
      if ('edit' in source)
        return [
          { kind: 'edit', action: source.edit, name: editNames[source.edit] },
        ]
      if ('system' in source) return [{ kind: 'system', item: source.system }]
      if ('submenu' in source)
        return [
          openRecent(submenus[source.submenu], byId.get('switch-workspace')),
        ]
      const command = byId.get(source.command)
      if (!command) return []
      return [
        {
          kind: 'command',
          id: command.id,
          name: command.name,
          shortcut: command.shortcut,
          enabled: command.run !== undefined,
        },
      ]
    }),
  }))
}

/** More follows the shortcut of Switch workspace, including a user binding. */
function openRecent(entries: MenuItem[] = [], more?: CommandEntry): MenuItem {
  const empty: MenuItem = {
    kind: 'command',
    id: 'recent-empty',
    name: 'No recent workspaces',
    enabled: false,
  }
  return {
    kind: 'submenu',
    id: 'open-recent',
    name: 'Open Recent',
    enabled: true,
    items: [
      ...(entries.length ? entries : [empty]),
      { kind: 'separator' },
      {
        kind: 'command',
        id: 'switch-workspace',
        name: 'More…',
        shortcut: more?.shortcut,
        enabled: !!more?.run,
      },
    ],
  }
}
