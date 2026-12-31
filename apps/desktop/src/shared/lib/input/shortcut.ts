import type { Platform } from '../platform'

const macKeys: Record<string, string> = {
  mod: '⌘',
  cmd: '⌘',
  shift: '⇧',
  alt: '⌥',
  ctrl: '⌃',
}
const pcKeys: Record<string, string> = {
  mod: 'Ctrl',
  shift: 'Shift',
  alt: 'Alt',
  ctrl: 'Ctrl',
}

/**
 * The keys of a shortcut, one for each key press: two for a chord such as
 * `mod+k mod+o` or `mod+k p`, whose presses a space separates and whose first
 * press has a modifier, as each chord of VS Code, and one for each other
 * shortcut, also for a pointer gesture such as `Drag a tab`.
 */
export const strokesOf = (shortcut: string): string[] =>
  /^\S+\+\S+ \S+$/.test(shortcut) ? shortcut.split(' ') : [shortcut]

/**
 * Splits one key press of a shortcut, such as `mod+shift+p`, into the keys
 * that the platform shows.
 * `mod` is Command on macOS and Ctrl on Windows and Linux, and `cmd` is
 * Command. The last part is the key, such as `p`, `PageDown` or `Plus`, the
 * key `+`.
 *
 * @returns The keys in the platform order, for example `['⇧', '⌘', 'P']` on macOS and `['Ctrl', 'Shift', 'P']` elsewhere.
 */
export function shortcutKeys(shortcut: string, platform: Platform): string[] {
  const parts = shortcut.split('+')
  const key = parts.pop() ?? ''
  const held = parts.map((part) => part.toLowerCase())
  const names = platform === 'macos' ? macKeys : pcKeys
  const order =
    platform === 'macos'
      ? ['ctrl', 'alt', 'shift', 'mod', 'cmd']
      : ['mod', 'ctrl', 'alt', 'shift']
  const modifiers = order
    .filter((modifier) => held.includes(modifier))
    .map((modifier) => names[modifier])
  // `Plus` is the key `+`, which a shortcut cannot hold as the key.
  const shown = key === 'Plus' ? '+' : key
  return [
    ...new Set(modifiers),
    shown.length === 1 ? shown.toUpperCase() : shown,
  ]
}

/**
 * The shortcut as one string, for a tooltip or an accessible description:
 * the presses of a chord with a space between them, as `Ctrl+K Ctrl+O` or
 * `⌘K ⌘O`.
 */
export function formatShortcut(shortcut: string, platform: Platform): string {
  return strokesOf(shortcut)
    .map((stroke) =>
      shortcutKeys(stroke, platform).join(platform === 'macos' ? '' : '+'),
    )
    .join(' ')
}
