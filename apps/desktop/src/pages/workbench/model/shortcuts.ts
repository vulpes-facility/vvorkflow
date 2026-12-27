import type { SystemItem } from '@/shared/api'
import type { Platform } from '@/shared/lib'

/**
 * Focus editor group `number`, with the key of VS Code first. A terminal on
 * Windows and Linux gives Ctrl and a digit to its program, as it gives each
 * Ctrl key without Shift, and Ctrl+Shift and a digit to the workbench, so
 * that key also focuses the group there.
 */
const focusGroup = (number: number) => ({
  name: `Focus editor group ${number}`,
  platformKeys: {
    macos: [`cmd+${number}`],
    other: [`ctrl+${number}`, `ctrl+shift+${number}`],
  },
})

/** A command of the workbench or of the editor. */
export interface CommandSpec {
  /** The name, as the menus, the palette, the buttons and Hotkeys show it. */
  readonly name?: string
  /**
   * The keys, such as `mod+shift+t`, or a chord of two presses with a space
   * between them, such as `mod+k mod+o`. Each key runs the command. The
   * menus, the palette and the tooltips show the first key, which each
   * platform has.
   */
  readonly keys?: readonly string[]
  /**
   * The keys of macOS and of the other systems, for a command whose keys
   * differ by system, in the place of `keys`.
   */
  readonly platformKeys?: {
    readonly macos: readonly string[]
    readonly other: readonly string[]
    readonly linux?: readonly string[]
  }
  /**
   * A key of the command runs it only in a code editor, as Find and replace
   * does: from another place, the key goes on to its target. The menus and
   * the palette run it for the editor of the active tab.
   */
  readonly editor?: true
  /** Only a terminal can take the shortcut of this command. */
  readonly terminal?: true
  /** A key that the user holds runs the command again, as a zoom key does. */
  readonly repeats?: true
}

/** The commands that take another key from the user in Settings > Hotkeys. */
export const assignable = {
  'markdown-preview': {
    name: 'Toggle Markdown preview',
    keys: ['ctrl+shift+v'],
  },
  'go-to-line': { name: 'Go to line', keys: ['ctrl+g'] },
  // The keys of VS Code on each system. Shift with - prints _.
  'go-back': {
    name: 'Go back',
    platformKeys: {
      macos: ['ctrl+-'],
      other: ['alt+ArrowLeft'],
      linux: ['ctrl+alt+-'],
    },
  },
  'go-forward': {
    name: 'Go forward',
    platformKeys: {
      macos: ['ctrl+shift+_'],
      other: ['alt+ArrowRight'],
      linux: ['ctrl+shift+_'],
    },
  },
  // Command+H hides the app on macOS, so Option+Command+F, as in VS Code.
  replace: {
    name: 'Replace',
    platformKeys: { macos: ['cmd+alt+f'], other: ['ctrl+h'] },
    editor: true,
  },
  // The keys of VS Code: Replace in files opens Search with Replace.
  'replace-in-files': { name: 'Replace in files', keys: ['mod+shift+h'] },
  'clear-search-results': { name: 'Clear search results' },
  // The key of VS Code. Alt alone with a letter is a key of the editor only.
  'toggle-word-wrap': {
    name: 'Toggle word wrap',
    keys: ['alt+z'],
    editor: true,
  },
  'terminal-clear': {
    name: 'Clear terminal',
    terminal: true,
    platformKeys: { macos: ['cmd+k'], other: ['ctrl+shift+k'], linux: [] },
  },
  // No default key: Ctrl+Shift+B is Run Build Task in VS Code.
  'line-history': { name: 'Show the line history' },
  'language-mode': { name: 'Change language mode' },
  'markdown-split': { name: 'Open Markdown preview to the side' },
  'new-window': { name: 'New window', keys: ['mod+shift+n'] },
  // The key of VS Code. A terminal on Windows and Linux gives Ctrl+N to its
  // program, which reads it as the next line of its history.
  'new-text-file': { name: 'New text file', keys: ['mod+n'] },
  'new-project': { name: 'New project…' },
  // The keys of VS Code: Command+O opens a file or a folder on macOS.
  'open-folder': {
    name: 'Open folder…',
    platformKeys: { macos: ['cmd+o'], other: ['mod+k mod+o'] },
  },
  'open-workspace': { name: 'Open workspace…' },
  // The key of Open Recent of VS Code, also Control+R on macOS.
  'switch-workspace': { name: 'Switch workspace…', keys: ['ctrl+r'] },
  'add-project': { name: 'Add project to workspace…' },
  // Ctrl+Shift+` of VS Code, by the keyboard rule: Shift with the backquote
  // prints ~ on a US layout.
  'new-terminal': { name: 'New terminal', keys: ['ctrl+shift+~'] },
  'new-browser-tab': { name: 'New browser tab' },
  // The keys of the tabs of Windows Terminal and GNOME Terminal, and on
  // macOS also of Terminal.app. With Command, WKWebView gives the key of
  // Command+Shift+] as `]`.
  'next-tab': {
    name: 'Next tab',
    keys: ['ctrl+Tab', 'ctrl+PageDown', 'cmd+shift+]'],
  },
  'previous-tab': {
    name: 'Previous tab',
    keys: ['ctrl+shift+Tab', 'ctrl+PageUp', 'cmd+shift+['],
  },
  // A preview tab that the next preview does not replace.
  'keep-tab-open': { name: 'Keep tab open', keys: ['mod+k Enter'] },
  'toggle-pin-tab': { name: 'Toggle pin tab' },
  // No default key: Ctrl+Shift+K and Command+Shift+K delete a line in the
  // editor.
  'close-other-tabs': { name: 'Close other tabs' },
  'close-tabs-to-right': { name: 'Close tabs to the right' },
  'close-saved-tabs': { name: 'Close saved tabs' },
  'close-all-tabs': { name: 'Close all tabs', keys: ['mod+k mod+w'] },
  'reopen-closed-tab': { name: 'Reopen closed tab', keys: ['mod+shift+t'] },
  'copy-path': { name: 'Copy path', keys: ['mod+k p'] },
  'copy-relative-path': { name: 'Copy relative path' },
  'reveal-in-explorer': { name: 'Reveal in Explorer' },
  'reveal-in-os': { name: 'Reveal in file manager', keys: ['mod+k r'] },
  // The keys of VS Code and the browsers.
  'move-tab-left': { name: 'Move tab left', keys: ['ctrl+shift+PageUp'] },
  'move-tab-right': { name: 'Move tab right', keys: ['ctrl+shift+PageDown'] },
  // The key of VS Code. A terminal on Windows and Linux gives Ctrl+\ to its
  // program, which reads it as SIGQUIT.
  'split-editor-right': { name: 'Split editor right', keys: ['mod+\\'] },
  'split-editor-down': { name: 'Split editor down' },
  'split-editor-left': { name: 'Split editor left' },
  'split-editor-up': { name: 'Split editor up' },
  'focus-group-1': focusGroup(1),
  'focus-group-2': focusGroup(2),
  'focus-group-3': focusGroup(3),
  'focus-group-4': focusGroup(4),
  'focus-group-5': focusGroup(5),
  'focus-group-6': focusGroup(6),
  'focus-group-7': focusGroup(7),
  'focus-group-8': focusGroup(8),
  'focus-group-9': focusGroup(9),
  'focus-next-group': { name: 'Focus next editor group' },
  'focus-previous-group': { name: 'Focus previous editor group' },
  'reset-editor-group-sizes': { name: 'Reset editor group sizes' },
  'toggle-editor-group-size': { name: 'Toggle maximized editor group' },
  engines: { name: 'Engine settings' },
  settings: { name: 'Settings', keys: ['mod+,'] },
  'show-source-control': {
    name: 'Show Source Control',
    keys: ['ctrl+shift+g'],
  },
  'show-workspaces': { name: 'Show Workspaces' },
  'reveal-workspace': { name: 'Reveal workspace in Workspaces' },
  'reveal-engine': { name: 'Reveal engine in Workspaces' },
  'show-agents': { name: 'Show Agents' },
  'show-mail': { name: 'Show Pager' },
  'quick-open': { name: 'Quick Open', keys: ['mod+p'] },
  'command-palette': { name: 'Command palette', keys: ['mod+shift+p'] },
  // The keys of Windows Terminal, GNOME Terminal and Terminal.app, and of
  // VS Code: = and + (with Shift on a US layout, without it on a German
  // one, and on the number pad), - and 0. With Command, WKWebView gives the
  // key of Command+Shift+= as `=`. Control stays with the terminal on macOS
  // (docs/architecture/terminals.md, "Zoom").
  'zoom-in': {
    name: 'Zoom in',
    platformKeys: {
      macos: ['cmd+=', 'cmd+shift+=', 'cmd+Plus', 'cmd+shift+Plus'],
      other: ['ctrl+=', 'ctrl+Plus', 'ctrl+shift+Plus'],
    },
    repeats: true,
  },
  'zoom-out': {
    name: 'Zoom out',
    platformKeys: { macos: ['cmd+-'], other: ['ctrl+-'] },
    repeats: true,
  },
  'zoom-reset': {
    name: 'Reset zoom',
    platformKeys: { macos: ['cmd+0'], other: ['ctrl+0'] },
  },
} as const satisfies Record<string, CommandSpec & { name: string }>

/** The commands that keep their key, and those with no key. */
const fixed = {
  'show-explorer': { name: 'Show Explorer', keys: ['mod+shift+e'] },
  'show-search': { name: 'Show Search', keys: ['mod+shift+f'] },
  'toggle-side-bar': { name: 'Toggle side bar', keys: ['mod+b'] },
  save: { name: 'Save', keys: ['mod+s'] },
  'close-tab': { name: 'Close tab', keys: ['mod+w'] },
  'close-window': { name: 'Close window', keys: ['mod+shift+w'] },
  find: { name: 'Find', keys: ['mod+f'] },
  'open-external-terminal': { name: 'Open in external terminal' },
  'keyboard-shortcuts': { name: 'Keyboard shortcuts' },
  'check-for-updates': { name: 'Check for updates' },
  about: { name: 'About vvorkflow' },
  exit: { name: 'Exit' },
  // A command of the editor only, which the palette does not list.
  'expand-unchanged': { keys: ['mod+alt+u'] },
} as const satisfies Record<string, CommandSpec>

/**
 * The one table of the commands of the workbench and the editor
 * (docs/architecture/workbench.md, "Commands and input"): the name and the
 * keys of each. The menus, the palette, the buttons and Hotkeys read the
 * names from it, and no other table keeps a copy. No two commands have the
 * same key on a platform.
 *
 * A key is its modifiers and the key of the keyboard rule (`shortcutKey`): a
 * letter in lower case, a digit, a character, or the name of a key, such as
 * `Tab`, or `Plus` for the character `+`, which joins the parts of a key. `mod` is Command on macOS and Ctrl elsewhere; `ctrl` is Control on
 * macOS, and the same as `mod` elsewhere; `cmd` is Command, so a key with it
 * is a key of macOS only.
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

/** Native items from menu.rs. Only the macOS menus use these items.
 * Quit and Minimize reserve their keys on the other platforms too. */
export const nativeShortcuts: Partial<
  Record<SystemItem, { name: string; shortcut: string }>
> = {
  hide: { name: 'Hide vvorkflow', shortcut: 'cmd+h' },
  hideOthers: { name: 'Hide others', shortcut: 'cmd+alt+h' },
  quit: { name: 'Quit vvorkflow', shortcut: 'mod+q' },
  minimize: { name: 'Minimize', shortcut: 'mod+m' },
  fullscreen: { name: 'Enter full screen', shortcut: 'cmd+ctrl+f' },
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
  ...Object.values(nativeShortcuts).map(({ shortcut }) => shortcut),
  'mod+shift+c',
  'mod+alt+i',
]

export type Bindings = Record<string, string>

/**
 * The key that shows for a command on a platform: the key that the user set,
 * or the first key of the table on the platform.
 */
export const shortcutOf = (
  id: string,
  platform: Platform,
  changes?: Bindings,
): string | undefined => keysOf(id, platform, changes)[0]

/** Whether a key of the table is a key of a platform. */
const onPlatform = (key: string, platform: Platform) =>
  platform === 'macos' || !key.split(/[+ ]/).includes('cmd')

/** The keys of the table for a command on a platform. */
const tableKeys = (spec: CommandSpec | undefined, platform: Platform) =>
  (spec?.platformKeys
    ? (spec.platformKeys[platform === 'windows' ? 'other' : platform] ??
      spec.platformKeys.other)
    : (spec?.keys ?? [])
  ).filter((key) => onPlatform(key, platform))

/**
 * The keys of a command on a platform: the key that the user set, which
 * takes the place of each key of the table, or the keys of the table. A key
 * that the user set for another command wins over a key of the table, also
 * over a chord that starts with it: Hotkeys reserves each key of the table,
 * but a key that the user set before the table took it stays the key of the
 * user.
 */
export function keysOf(
  id: string,
  platform: Platform,
  changes?: Bindings,
): readonly string[] {
  const set = changes?.[id]
  if (set !== undefined) return [set]
  const keys = tableKeys(bindings[id], platform)
  const taken = Object.entries(changes ?? {}).flatMap(([other, key]) =>
    other !== id && key ? [normalize(key, platform)] : [],
  )
  if (!taken.length) return keys
  return keys.filter((key) => {
    const shown = normalize(key, platform)
    return !taken.some((user) => shown === user || shown.startsWith(user + ' '))
  })
}

/** The keys that the system keeps on a platform. */
export const systemKeysOf = (platform: Platform) =>
  systemKeys.filter((key) => onPlatform(key, platform))

/**
 * The command of the table that a key, as `chord` gives it, runs, or that a
 * chord runs, as its two presses with a space between them. A key of Alt
 * alone with a character runs only a command of the editor (`altOnly`).
 */
export function commandOf(key: string, platform: Platform, changes?: Bindings) {
  return Object.keys(bindings).find(
    (id) =>
      (!altOnly(key) || bindings[id]?.editor) &&
      keysOf(id, platform, changes).some(
        (other) => normalize(other, platform) === key,
      ),
  )
}

/**
 * Whether a key, as `chord` gives it, is the first press of a chord of a
 * command on a platform, such as `mod+k` of `mod+k mod+o`.
 */
export function startsChord(
  key: string,
  platform: Platform,
  changes?: Bindings,
) {
  return Object.keys(bindings).some((id) =>
    keysOf(id, platform, changes).some((other) =>
      normalize(other, platform).startsWith(key + ' '),
    ),
  )
}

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

/** The text typed in a list, including characters from AltGr and Option. */
export function typeAheadKey(
  event: KeyPress,
  platform: Platform,
): string | undefined {
  if (
    event.isComposing ||
    event.keyCode === 229 ||
    event.metaKey ||
    [...event.key].length !== 1
  )
    return
  if (
    isAltGraph(event) ||
    (platform === 'windows' && event.ctrlKey && event.altKey)
  )
    return event.key
  if (!event.ctrlKey && (!event.altKey || platform === 'macos'))
    return event.key
}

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
 * The character `+` is the key `Plus`, because `+` joins the parts of a key.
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
  // A webview can identify a navigation key only by its code.
  if (event.key === 'Unidentified' && namedKeys.has(code)) return code
  if (!altGraph && /^Digit[0-9]$/.test(code)) return code.slice(5)
  if (event.key === '+') return 'Plus'
  if (/^[\x20-\x7e]$/.test(event.key)) return event.key.toLowerCase()
  const position = usCharacters[code]
  if (position) return altGraph ? undefined : position
  return event.key
}

/** The names of the keys that the table uses, such as `Tab`. */
const namedKeys = new Set(
  Object.values(bindings).flatMap(({ keys = [], platformKeys }) =>
    [
      ...keys,
      ...(platformKeys?.macos ?? []),
      ...(platformKeys?.other ?? []),
      ...(platformKeys?.linux ?? []),
    ]
      .flatMap((key) => key.split(' '))
      .map((key) => key.slice(key.lastIndexOf('+') + 1))
      .filter((key) => key.length > 1),
  ),
)

/** A letter, a digit or the comma: the keys that Hotkeys records. */
const writingKey = /^[a-z0-9,]$/

/**
 * The key of a keydown with Ctrl or Command, such as `mod+shift+t`, for the
 * commands of the table: a letter, a digit or the comma; the name of a key
 * that the table uses, such as `Tab`, and no other name, such as `Shift`,
 * `Dead` or `Unidentified`; or another ASCII character of `key` without Alt,
 * because Alt with a character makes text: Windows can give AltGr as
 * Ctrl+Alt, and Option makes text on macOS. Thus the US character of the
 * position of a dead key is no key here. On Linux, where AltGr has its own
 * modifier, Ctrl and Alt with a character is a key, such as `ctrl+alt+-`.
 *
 * Alt with no Ctrl and no Command makes a key with a letter, a digit or the
 * comma, such as `alt+z`, which only a command of the editor takes
 * (`commandOf`, `recordable`), and with the name of a key of the table, such
 * as `alt+ArrowLeft`.
 *
 * With `plain`, for the second press of a chord, a key needs no modifier,
 * such as `p` or `Enter`.
 */
export function chord(event: KeyPress, platform: Platform, plain = false) {
  const key = shortcutKey(event, platform)
  if (!key) return
  const named = writingKey.test(key) || namedKeys.has(key)
  const character =
    /^[\x21-\x7e]$/.test(key) &&
    key === event.key &&
    (!event.altKey || (platform === 'linux' && event.ctrlKey))
  const altOnly = event.altKey && !event.ctrlKey && !event.metaKey
  if (
    !(named || character) ||
    (!plain && !event.ctrlKey && !event.metaKey && !(altOnly && named)) ||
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

/**
 * Whether a key of `chord` has Alt with no Ctrl and no Command, which only a
 * command of the editor takes, in a code editor: elsewhere Alt opens the menu
 * bar of Windows and Linux, goes to a program in a terminal, and makes text
 * with Option on macOS.
 */
export const altOnly = (key: string) =>
  key.startsWith('alt+') && !namedKeys.has(key.slice(4))

/**
 * Whether Hotkeys takes a key of `chord` from the user for a command: Ctrl
 * or Command with a letter, a digit or the comma, or for a command of the
 * editor (`editor`) also Alt alone with one of them.
 */
export const recordable = (key: string, editor = false) =>
  /\+[a-z0-9,]$/.test(key) && (editor || !altOnly(key))

/** A key of the table as `chord` gives it on a platform. */
export const normalize = (key: string, platform: Platform) =>
  key
    .split(' ')
    .map((stroke) =>
      platform === 'macos'
        ? stroke.replace(/^cmd\+/, 'mod+')
        : stroke.replace(/^ctrl\+/, 'mod+'),
    )
    .join(' ')

/** The key of a command of the table as a key of CodeMirror, such as `Ctrl-Alt-u`. */
export function editorKey(id: string, platform: Platform): string | undefined {
  const names: Record<string, string> = {
    mod: platform === 'macos' ? 'Meta' : 'Ctrl',
    ctrl: 'Ctrl',
    alt: 'Alt',
    shift: 'Shift',
  }
  return keysOf(id, platform)[0]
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
  const own = normalize(key, platform)
  // A key that is the first press of a chord takes each chord that starts
  // with it.
  const matches = (other?: string) => {
    const shown = other && normalize(other, platform)
    return !!shown && (shown === own || shown.startsWith(own + ' '))
  }
  // Reserve each default so resetting another action always works.
  for (const [name, item] of Object.entries(bindings))
    if (
      name !== id &&
      (matches(changes[name]) || keysOf(name, platform).some(matches))
    )
      return item.name ?? 'a built-in command'
  if (systemKeysOf(platform).some(matches)) return 'a built-in command'
}
