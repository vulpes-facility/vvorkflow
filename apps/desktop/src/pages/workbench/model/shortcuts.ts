import type { Platform } from '@/shared/lib'

export const bindings: Record<string, { name: string; key?: string }> = {
  'markdown-preview': { name: 'Toggle Markdown preview', key: 'ctrl+shift+v' },
  'go-to-line': { name: 'Go to line', key: 'ctrl+g' },
  'go-back': { name: 'Go back', key: 'ctrl+alt+b' },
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
}

export type Bindings = Record<string, string>

export function chord(
  event: Pick<
    KeyboardEvent,
    'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'key' | 'code'
  >,
  platform: Platform,
) {
  const key = /^Key[A-Z]$/.test(event.code) ? event.code.slice(3) : event.key
  if (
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
      return item.name
  if (
    [
      'mod+x',
      'mod+c',
      'mod+v',
      'mod+a',
      'mod+z',
      'mod+y',
      'mod+shift+z',
      'mod+s',
      'mod+w',
      'mod+shift+w',
      'mod+f',
      'mod+shift+f',
      'mod+shift+e',
      'mod+b',
      'mod+q',
      'mod+m',
      'mod+h',
      'mod+shift+c',
      'mod+alt+i',
    ].some(matches)
  )
    return 'a built-in command'
}
