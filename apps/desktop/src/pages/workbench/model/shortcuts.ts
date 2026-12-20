import type { Platform } from '@/shared/lib'

/**
 * The one table of the keys of the commands of the workbench and the editor
 * (docs/architecture/workbench.md, "Commands and input"). Each command has
 * at most one key, and no two commands have the same key on a platform. A
 * command with a `name` takes another key from the user in Settings; the
 * others keep their key.
 *
 * `mod` is Command on macOS and Ctrl elsewhere; `ctrl` is Control on macOS,
 * and the same as `mod` elsewhere.
 */
export const bindings: Record<string, { name?: string; key?: string }> = {
  'markdown-preview': { name: 'Toggle Markdown preview', key: 'ctrl+shift+v' },
  'go-to-line': { name: 'Go to line', key: 'ctrl+g' },
  'go-back': { name: 'Go back', key: 'ctrl+alt+b' },
  'line-history': { name: 'Show the line history', key: 'mod+shift+b' },
  'language-mode': { name: 'Change language mode' },
  'markdown-split': { name: 'Preview to the side' },
  'new-window': { name: 'New window', key: 'mod+shift+n' },
  'new-project': { name: 'New project', key: 'mod+n' },
  'open-folder': { name: 'Open folder', key: 'mod+o' },
  'open-workspace': { name: 'Open workspace' },
  'add-project': { name: 'Add project to workspace' },
  'new-terminal': { name: 'New terminal', key: 'mod+shift+t' },
  'new-browser-tab': { name: 'New browser tab' },
  engines: { name: 'Engine settings' },
  settings: { name: 'Settings', key: 'mod+,' },
  'show-source-control': { name: 'Show Source Control', key: 'ctrl+shift+g' },
  'show-agents': { name: 'Show Agents' },
  'show-mail': { name: 'Show Pager' },
  'quick-open': { name: 'Quick Open', key: 'mod+p' },
  'command-palette': { name: 'Command palette', key: 'mod+shift+p' },
  // The keys that the user does not change.
  'show-explorer': { key: 'mod+shift+e' },
  'show-search': { key: 'mod+shift+f' },
  'toggle-side-bar': { key: 'mod+b' },
  save: { key: 'mod+s' },
  'close-tab': { key: 'mod+w' },
  'close-window': { key: 'mod+shift+w' },
  find: { key: 'mod+f' },
  'expand-unchanged': { key: 'mod+alt+u' },
}

/**
 * The keys of the text fields, the editor, and the system, which no command
 * of the table takes.
 */
export const systemKeys = [
  'mod+x',
  'mod+c',
  'mod+v',
  'mod+a',
  'mod+z',
  'mod+y',
  'mod+shift+z',
  'mod+q',
  'mod+m',
  'mod+h',
  'mod+shift+c',
  'mod+alt+i',
]

export type Bindings = Record<string, string>

/** The key of a command: the key that the user set, or the key of the table. */
export const shortcutOf = (id: string, changes?: Bindings) =>
  changes?.[id] ?? bindings[id]?.key

type KeyPress = Pick<
  KeyboardEvent,
  'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'key' | 'code'
> &
  Partial<Pick<KeyboardEvent, 'getModifierState'>>

/**
 * AltGr makes text, never a shortcut. On Windows it comes as Ctrl+Alt, so a
 * character such as `{` on AltGr+B would otherwise run Ctrl+Alt+B.
 */
export const isAltGraph = (event: KeyPress) =>
  event.getModifierState?.('AltGraph') === true

export function chord(event: KeyPress, platform: Platform) {
  const key = /^Key[A-Z]$/.test(event.code) ? event.code.slice(3) : event.key
  if (
    isAltGraph(event) ||
    !/^[a-z0-9,]$/i.test(key) ||
    (!event.ctrlKey && !event.metaKey) ||
    (event.metaKey && platform !== 'macos')
  )
    return
  return [
    event.metaKey && 'mod',
    event.ctrlKey && (platform === 'macos' ? 'ctrl' : 'mod'),
    event.altKey && 'alt',
    event.shiftKey && 'shift',
    key.toLowerCase(),
  ]
    .filter(Boolean)
    .join('+')
}

export const normalize = (key: string, platform: Platform) =>
  platform === 'macos' ? key : key.replace(/^ctrl\+/, 'mod+')

/** The key of a command of the table as a key of CodeMirror, such as `Ctrl-Alt-u`. */
export function editorKey(id: string, platform: Platform): string | undefined {
  const names: Record<string, string> = {
    mod: platform === 'macos' ? 'Meta' : 'Ctrl',
    ctrl: 'Ctrl',
    alt: 'Alt',
    shift: 'Shift',
  }
  return bindings[id]?.key
    ?.split('+')
    .map((part) => names[part] ?? part)
    .join('-')
}

export function conflict(
  id: string,
  key: string,
  changes: Bindings,
  platform: Platform,
) {
  const matches = (other?: string) =>
    other && normalize(other, platform) === normalize(key, platform)
  // Reserve each default so resetting another action always works.
  for (const [name, item] of Object.entries(bindings))
    if (name !== id && (matches(changes[name]) || matches(item.key)))
      return item.name ?? 'a built-in command'
  if (systemKeys.some(matches)) return 'a built-in command'
}
