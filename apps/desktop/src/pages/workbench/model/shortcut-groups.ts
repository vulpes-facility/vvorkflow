import type { MenuItem } from '@/shared/api'
import {
  formatShortcut,
  shortcutKeys,
  strokesOf,
  type Platform,
} from '@/shared/lib'
import { matchCommands } from './commands'
import { editShortcut, menusFor, type CommandEntry } from './menus'
import { gestureShortcut, pointerGestures } from './pointer-gestures'
import { nativeShortcuts } from './shortcuts'

interface Row {
  name: string
  shortcut: string
}

// Screen readers can omit symbols and punctuation. Keep the order of the
// keycaps, including Control and Command on macOS.
const keyNames: Record<string, string> = {
  '⌘': 'Command',
  '⌃': 'Control',
  '⌥': 'Option',
  '⇧': 'Shift',
  Ctrl: 'Control',
  ',': 'Comma',
  '.': 'Period',
  '=': 'Equals',
  '-': 'Minus',
  '+': 'Plus',
  '[': 'Left bracket',
  ']': 'Right bracket',
  '/': 'Slash',
  '\\': 'Backslash',
  ';': 'Semicolon',
  "'": 'Quote',
  '`': 'Backquote',
  PageUp: 'Page Up',
  PageDown: 'Page Down',
}

/**
 * Use the window's bindings before macOS hides accelerators for the current
 * focus. A shortcut stays in the reference when its command is disabled.
 */
export function shortcutGroups(
  platform: Platform,
  commands: CommandEntry[],
  filter: string,
) {
  const remaining = new Map<string, Row>()
  for (const { id, name, shortcut, menuOnly } of commands)
    if (shortcut && !menuOnly) remaining.set(id, { name, shortcut })

  // A command such as Close window can occur in two menus. List it once,
  // with its own name even when a submenu calls it More.
  function rows(items: MenuItem[]): Row[] {
    return items.flatMap((item): Row[] => {
      if (item.kind === 'submenu') return rows(item.items)
      if (item.kind === 'system') {
        const row = nativeShortcuts[item.item]
        return row ? [row] : []
      }
      if (item.kind === 'edit')
        return [
          { name: item.name, shortcut: editShortcut(item.action, platform) },
        ]
      if (item.kind !== 'command') return []
      const row = remaining.get(item.id)
      remaining.delete(item.id)
      return row ? [row] : []
    })
  }
  const groups = menusFor(platform, commands).map(({ label, items }) => ({
    label,
    items: rows(items),
  }))
  groups.push(
    { label: 'Other commands', items: [...remaining.values()] },
    {
      label: 'Pointer gestures',
      items: Object.values(pointerGestures).map(({ name, shortcut }) => ({
        name,
        shortcut: gestureShortcut(shortcut, platform),
      })),
    },
  )

  // A chord such as Ctrl+P or ⌘, includes literal punctuation. A word
  // search alone would also find Ctrl+Shift+P or every Command shortcut.
  const chord = filter
    .trim()
    .toLowerCase()
    .replace(/\s*\+\s*/g, '+')
  const byKey = chord.includes('+') || /^[⌘⌃⌥⇧]\S/u.test(chord)
  const query = filter.replace(/[⌘⌃⌥⇧]/g, (key) => ' ' + keyNames[key] + ' ')
  return groups.flatMap(({ label, items }) => {
    const options = items.map(({ name, shortcut }) => {
      // The presses of a chord one after the other: Control + K, then
      // Control + O.
      const spoken = strokesOf(shortcut)
        .map((stroke) =>
          shortcutKeys(stroke, platform)
            .map((key) => keyNames[key] ?? key)
            .join(' + '),
        )
        .join(', then ')
      const keys = formatShortcut(shortcut, platform)
      return {
        name: [label, name, keys, spoken].join(' '),
        keys: [
          keys,
          spoken.replaceAll(' + ', '+'),
          shortcut.replace(
            /(^| )mod(?=\+)/g,
            '$1' + (platform === 'macos' ? 'cmd' : 'ctrl'),
          ),
        ],
        row: { name, shortcut, spoken },
      }
    })
    const results = byKey
      ? options.filter(({ keys }) =>
          keys.some((value) => value.toLowerCase().startsWith(chord)),
        )
      : matchCommands(options, query)
    const matches = results.map(({ row }) => row)
    return matches.length ? [{ label, items: matches }] : []
  })
}
