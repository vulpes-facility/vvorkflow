import type { Platform } from '@/shared/lib'

/** A command of the workbench or of the editor. */
interface CommandSpec {
  /** The name, as the menus, the palette, the buttons and Hotkeys show it. */
  readonly name?: string
  /** The key, such as `mod+shift+t`. */
  readonly key?: string
}

/** The commands that take another key from the user in Settings > Hotkeys. */
export const assignable = {
  'markdown-preview': { name: 'Toggle Markdown preview', key: 'ctrl+shift+v' },
  'go-to-line': { name: 'Go to line', key: 'ctrl+g' },
  'go-back': { name: 'Go back', key: 'ctrl+alt+b' },
  'line-history': { name: 'Show the line history', key: 'mod+shift+b' },
  'language-mode': { name: 'Change language mode' },
  'markdown-split': { name: 'Open Markdown preview to the side' },
  'new-window': { name: 'New window', key: 'mod+shift+n' },
  'new-project': { name: 'New project…', key: 'mod+n' },
  'open-folder': { name: 'Open folder…', key: 'mod+o' },
  'open-workspace': { name: 'Open workspace…' },
  'add-project': { name: 'Add project to workspace…' },
  'new-terminal': { name: 'New terminal', key: 'mod+shift+t' },
  'new-browser-tab': { name: 'New browser tab' },
  engines: { name: 'Engine settings' },
  settings: { name: 'Settings', key: 'mod+,' },
  'show-source-control': { name: 'Show Source Control', key: 'ctrl+shift+g' },
  'show-agents': { name: 'Show Agents' },
  'show-mail': { name: 'Show Pager' },
  'quick-open': { name: 'Quick Open', key: 'mod+p' },
  'command-palette': { name: 'Command palette', key: 'mod+shift+p' },
} as const satisfies Record<string, CommandSpec & { name: string }>

/** The commands that keep their key, and those with no key. */
const fixed = {
  'show-explorer': { name: 'Show Explorer', key: 'mod+shift+e' },
  'show-search': { name: 'Show Search', key: 'mod+shift+f' },
  'toggle-side-bar': { name: 'Toggle side bar', key: 'mod+b' },
  save: { name: 'Save', key: 'mod+s' },
  'close-tab': { name: 'Close tab', key: 'mod+w' },
  'close-window': { name: 'Close window', key: 'mod+shift+w' },
  find: { name: 'Find', key: 'mod+f' },
  'open-external-terminal': { name: 'Open in external terminal' },
  'check-for-updates': { name: 'Check for updates' },
  about: { name: 'About vvorkflow' },
  exit: { name: 'Exit' },
  // A command of the editor only, which the palette does not list.
  'expand-unchanged': { key: 'mod+alt+u' },
} as const satisfies Record<string, CommandSpec>

/**
 * The one table of the commands of the workbench and the editor
 * (docs/architecture/workbench.md, "Commands and input"): the name and the
 * key of each. The menus, the palette, the buttons and Hotkeys read the
 * names from it, and no other table keeps a copy. Each command has at most
 * one key, and no two commands have the same key on a platform.
 *
 * `mod` is Command on macOS and Ctrl elsewhere; `ctrl` is Control on macOS,
 * and the same as `mod` elsewhere.
 */
export const bindings: Readonly<Record<string, CommandSpec>> = {
  ...assignable,
  ...fixed,
}

type Named<T> = {
  [K in keyof T]: T[K] extends { name: string } ? K : never
}[keyof T]
/** A command of the table with a name. */
export type CommandId = Named<typeof assignable> | Named<typeof fixed>

const named: Readonly<Record<CommandId, { name: string }>> = {
  ...assignable,
  ...fixed,
}
/** The name of a command, from the one table of the commands. */
export const commandName = (id: CommandId) => named[id].name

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

export type KeyPress = Pick<
  KeyboardEvent,
  'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'key'
> &
  Partial<
    Pick<KeyboardEvent, 'code' | 'isComposing' | 'keyCode' | 'getModifierState'>
  >

/**
 * AltGr makes text, never a shortcut. On Windows it comes as Ctrl+Alt, so a
 * character such as `{` on AltGr+B would otherwise run Ctrl+Alt+B.
 */
export const isAltGraph = (event: KeyPress) =>
  event.getModifierState?.('AltGraph') === true

/** The character of each writing key of a US layout, by its `code`. */
const usCharacters: Record<string, string> = {
  ...Object.fromEntries(
    [...'abcdefghijklmnopqrstuvwxyz'].map((c) => ['Key' + c.toUpperCase(), c]),
  ),
  ...Object.fromEntries([...'0123456789'].map((c) => ['Digit' + c, c])),
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
}

/**
 * The key of a keydown for a shortcut, by the keyboard rule
 * (docs/architecture/workbench.md, "Keyboard"): the character that the
 * layout prints, and the US character of the position only as a fallback.
 * No key for a key of an IME composition or for the text of AltGr.
 */
export function shortcutKey(
  event: KeyPress,
  platform: Platform,
): string | undefined {
  if (event.isComposing || event.keyCode === 229 || isAltGraph(event)) return
  // Windows can give AltGr as Ctrl+Alt: there the character decides.
  const altGraph = platform === 'windows' && event.ctrlKey && event.altKey
  const code = event.code ?? ''
  if (!altGraph && /^Digit[0-9]$/.test(code)) return code.slice(5)
  if (/^[\x20-\x7e]$/.test(event.key)) return event.key.toLowerCase()
  const position = usCharacters[code]
  if (position) return altGraph ? undefined : position
  return event.key
}

export function chord(event: KeyPress, platform: Platform) {
  const key = shortcutKey(event, platform)
  if (
    !key ||
    !/^[a-z0-9,]$/.test(key) ||
    (!event.ctrlKey && !event.metaKey) ||
    (event.metaKey && platform !== 'macos')
  )
    return
  return [
    event.metaKey && 'mod',
    event.ctrlKey && (platform === 'macos' ? 'ctrl' : 'mod'),
    event.altKey && 'alt',
    event.shiftKey && 'shift',
    key,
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
