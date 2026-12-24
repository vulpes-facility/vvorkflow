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
import { bindings, chord, commandOf, type Bindings } from './shortcuts'

/**
 * Whether a key of the command `id` runs it from `target`, the element with
 * the focus. An input owns its text processing, CodeMirror has its own Save
 * and Find, and a command of the editor runs by its key only in a code
 * editor (`CommandSpec.editor`): from another place the key goes on to its
 * target.
 */
export function keyRuns(id: string, target: Element | null): boolean {
  if (
    target?.closest('input,textarea,select,[contenteditable=true]') &&
    !target.closest('.cm-content,.xterm') &&
    (id.startsWith('markdown-') ||
      [
        'find',
        'save',
        'language-mode',
        'go-to-line',
        'go-back',
        'go-forward',
        'line-history',
      ].includes(id))
  )
    return false
  if (bindings[id]?.terminal) return !!target?.closest('[data-terminal]')
  const editor = target?.closest('.cm-editor')
  if (editor && ['save', 'find'].includes(id)) return false
  return !bindings[id]?.editor || !!editor
}

/** All window inputs resolve the id against the last committed command table.
 * Discard delayed requests when their workspace or active panel changes. A
 * key runs the command whose key it is in the one table of the keys, or
 * whose key the user set in `hotkeys`. */
export function useWorkbenchCommands(
  platform: Platform,
  table: CommandEntry[],
  blocked: boolean,
  panel: unknown,
  workspace: unknown,
  hotkeys?: Bindings,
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
    entry.run && !entry.menuOnly ? [{ ...entry, run: action(entry.id) }] : [],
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
    const id = palette
      ? 'command-palette'
      : !mac && key === 'mod+shift+w'
        ? 'close-tab'
        : key && commandOf(key, platform, hotkeys)
    const entry = id ? table.find((item) => item.id === id) : undefined
    if (!entry?.run || !keyRuns(entry.id, target)) return
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat || bindings[entry.id]?.repeats) runCommand(entry.id)
  })
  useEffect(() => {
    const run = (event: KeyboardEvent) => press(event)
    window.addEventListener('keydown', run, true)
    return () => window.removeEventListener('keydown', run, true)
  }, [])
  return { commands, runCommand, action }
}
