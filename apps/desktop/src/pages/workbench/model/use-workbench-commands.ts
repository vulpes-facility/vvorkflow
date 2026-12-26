import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useCallback,
  useState,
} from 'react'
import type { Platform } from '@/shared/lib'
import type { CommandEntry } from './menus'
import { chordStep, type ChordStep } from './chords'
import { dispatchCommand, type Command } from './commands'
import { hasModal, windowKey } from './command-input'
import { mouseNavigationAction } from './mouse-navigation'
import {
  bindings,
  commandOf,
  normalize,
  shortcutOf,
  startsChord,
  type Bindings,
} from './shortcuts'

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
 * whose key the user set in `hotkeys`.
 *
 * A key that is the first press of a chord, such as `mod+k` of
 * `mod+k mod+o`, waits for the second press (`waiting`), as in VS Code. The
 * next key ends the wait: a key of a chord runs its command, and Escape or
 * another key runs nothing; either way, the window takes the key. A press
 * of the pointer and a blur of the window end the wait too. While a chord
 * waits on macOS, a command of the native menu, whose key macOS takes
 * before the web view, is the second press with that key.
 */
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
    hotkeys?: Bindings
  } | null>(null)
  useLayoutEffect(() => {
    current.current = { table, blocked, panel, workspace, hotkeys }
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

  // The first press of a chord that waits for its second press.
  const [waiting, setWaiting] = useState<string>()
  const pending = useRef<string | undefined>(undefined)
  const wait = useCallback((key: string | undefined) => {
    pending.current = key
    setWaiting(key)
  }, [])

  /**
   * The command of a key of the last committed table that runs from
   * `target`, or none; with `byId`, the command `key` itself. On Windows and
   * Linux, Ctrl+Shift+W closes the tab, as Ctrl+W does.
   */
  const commandFor = useCallback(
    (key: string, target: Element | null, byId = false) => {
      const state = current.current
      if (!state) return
      const id = byId
        ? key
        : platform !== 'macos' && key === 'mod+shift+w'
          ? 'close-tab'
          : commandOf(key, platform, state.hotkeys)
      const entry = id ? state.table.find((item) => item.id === id) : undefined
      return entry?.run && keyRuns(entry.id, target) ? entry.id : undefined
    },
    [platform],
  )

  const press = useEffectEvent((event: KeyboardEvent) => {
    const first = pending.current
    const target = event.target instanceof Element ? event.target : null
    if (first === undefined && (blocked || !windowKey(event, platform, true)))
      return
    const palette =
      first === undefined &&
      event.key === 'F1' &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey
    const step: ChordStep = palette
      ? { kind: 'key', key: 'F1' }
      : chordStep(
          event,
          platform,
          first,
          (key) => !!commandFor(key, target),
          (key) => startsChord(key, platform, hotkeys),
        )
    const id =
      step.kind !== 'key'
        ? undefined
        : palette
          ? commandFor('command-palette', target, true)
          : commandFor(step.key, target)
    // A key of no command goes on to its target, but the second press of a
    // chord, which the window takes.
    if (step.kind === 'pass') return
    if (step.kind === 'key' && !id && first === undefined) return
    if (!('take' in step) || step.take) {
      event.preventDefault()
      event.stopPropagation()
    }
    if (step.kind === 'hold') return
    if (step.kind === 'wait') return wait(step.first)
    if (first !== undefined) wait(undefined)
    if (!id || blocked || hasModal()) return
    if (!event.repeat || bindings[id]?.repeats) runCommand(id)
  })
  useEffect(() => {
    const run = (event: KeyboardEvent) => press(event)
    const cancel = () => {
      if (pending.current !== undefined) wait(undefined)
    }
    window.addEventListener('keydown', run, true)
    window.addEventListener('pointerdown', cancel, true)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('keydown', run, true)
      window.removeEventListener('pointerdown', cancel, true)
      window.removeEventListener('blur', cancel)
    }
  }, [wait])

  useEffect(() => {
    // Cancel the history of the webview on mousedown. Cancelling pointerdown
    // instead also suppresses mouseup in WKWebView.
    const navigate = (event: MouseEvent) => {
      const id = mouseNavigationAction(event.button)
      if (!id) return
      event.preventDefault()
      if (event.type !== 'mouseup') return
      // A child browser page owns its own history and takes the focus away
      // from the document of the workbench.
      if (
        !document.hasFocus() ||
        document.activeElement?.matches('iframe, webview')
      )
        return
      runCommand(id)
    }
    window.addEventListener('mousedown', navigate, true)
    window.addEventListener('mouseup', navigate, true)
    window.addEventListener('auxclick', navigate, true)
    return () => {
      window.removeEventListener('mousedown', navigate, true)
      window.removeEventListener('mouseup', navigate, true)
      window.removeEventListener('auxclick', navigate, true)
    }
  }, [runCommand])

  /**
   * Runs a command of a menu. While a chord waits on macOS, a command of the
   * native menu whose key is the second press of a chord runs the chord, as
   * the key would; another command ends the wait and runs, also after a
   * click, which the menu does not tell from a key.
   */
  const runMenuCommand = useCallback(
    (id: string) => {
      const first = pending.current
      if (first !== undefined) {
        wait(undefined)
        const key = shortcutOf(id, platform, current.current?.hotkeys)
        const target =
          document.activeElement instanceof Element
            ? document.activeElement
            : null
        const chorded =
          key && commandFor(`${first} ${normalize(key, platform)}`, target)
        if (chorded) return runCommand(chorded)
      }
      runCommand(id)
    },
    [runCommand, commandFor, wait, platform],
  )
  return { commands, runCommand, runMenuCommand, action, waiting }
}
