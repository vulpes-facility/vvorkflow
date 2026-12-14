import { useEffect, useEffectEvent } from 'react'
import type { Platform } from '@/shared/lib'
import type { CommandEntry } from './menus'
import { isDialogKey } from './dialog-keys'
import { bindings, chord, normalize } from './shortcuts'
import { terminalKeyTarget } from './terminal-keys'

/** Use the same bindings as the menus and command palette. */
export function useActionShortcuts(platform: Platform, table: CommandEntry[]) {
  const press = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || isDialogKey(event))
      return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('[data-record-key]')) return
    if (
      target?.closest('.xterm') &&
      terminalKeyTarget(event, platform === 'macos') !== 'workbench'
    )
      return
    const key = chord(event, platform)
    const palette =
      event.key === 'F1' &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey
    const action = table.find((item) =>
      palette
        ? item.id === 'command-palette'
        : bindings[item.id] &&
          item.shortcut &&
          normalize(item.shortcut, platform) === key,
    )
    if (!action?.run) return
    if (
      action.id.startsWith('markdown-') &&
      target?.closest('input,textarea,[contenteditable=true]') &&
      !target.closest('.cm-content')
    )
      return
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) action.run()
  })
  useEffect(() => {
    const run = (event: KeyboardEvent) => press(event)
    window.addEventListener('keydown', run, true)
    return () => window.removeEventListener('keydown', run, true)
  }, [])
}
