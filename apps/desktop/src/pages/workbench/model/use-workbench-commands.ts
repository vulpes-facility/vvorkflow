import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useCallback,
} from 'react'
import type { Platform } from '@/shared/lib'
import type { CommandEntry } from './menus'
import { dispatchCommand, type Command } from './commands'
import { hasModal, windowKey } from './command-input'
import { chord, normalize } from './shortcuts'

/** All window inputs resolve the id against the last committed command table.
 * Discard delayed requests when their workspace or active panel changes. */
export function useWorkbenchCommands(
  platform: Platform,
  table: CommandEntry[],
  blocked: boolean,
  panel: unknown,
  workspace: unknown,
) {
  const current = useRef<{
    table: CommandEntry[]
    blocked: boolean
    panel: unknown
    workspace: unknown
  } | null>(null)
  useLayoutEffect(() => {
    current.current = { table, blocked, panel, workspace }
    return () => {
      current.current = null
    }
  })
  const runCommand = useCallback((id: string) => {
    const state = current.current
    if (state) dispatchCommand(state.table, id, state.blocked || hasModal())
  }, [])
  // An action keeps its identity while the active panel and the workspace
  // stay, so that a tab that reads it renders again only when they change.
  const action = useCallback(
    (id: string) => () => {
      const state = current.current
      if (state && state.panel === panel && state.workspace === workspace)
        runCommand(id)
    },
    [panel, workspace, runCommand],
  )
  const commands: Command[] = table.flatMap((entry) =>
    entry.run ? [{ ...entry, run: action(entry.id) }] : [],
  )

  const press = useEffectEvent((event: KeyboardEvent) => {
    if (blocked || !windowKey(event, platform, true)) return
    const target = event.target instanceof Element ? event.target : null
    const mac = platform === 'macos'
    const key = chord(event, platform)
    const palette =
      event.key === 'F1' &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey
    const entry = table.find((item) => {
      if (palette) return item.id === 'command-palette'
      if (!mac && key === 'mod+shift+w') return item.id === 'close-tab'
      return item.shortcut && normalize(item.shortcut, platform) === key
    })
    if (!entry?.run) return
    // An input owns its text processing. CodeMirror has its own Save and Find.
    if (
      target?.closest('input,textarea,select,[contenteditable=true]') &&
      !target.closest('.cm-content,.xterm') &&
      (entry.id.startsWith('markdown-') ||
        [
          'find',
          'save',
          'language-mode',
          'go-to-line',
          'go-back',
          'line-history',
        ].includes(entry.id))
    )
      return
    if (target?.closest('.cm-editor') && ['save', 'find'].includes(entry.id))
      return
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) runCommand(entry.id)
  })
  useEffect(() => {
    const run = (event: KeyboardEvent) => press(event)
    window.addEventListener('keydown', run, true)
    return () => window.removeEventListener('keydown', run, true)
  }, [])
  return { commands, runCommand, action }
}
