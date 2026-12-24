import type { Platform } from './platform'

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
 * Splits a shortcut such as `mod+shift+p` into the keys that the platform shows.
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

/** The shortcut as one string, for a tooltip or an accessible description. */
export function formatShortcut(shortcut: string, platform: Platform): string {
  return shortcutKeys(shortcut, platform).join(platform === 'macos' ? '' : '+')
}
