import { EditorView } from '@codemirror/view'
import { history, historyField } from '@codemirror/commands'
import { EditorState, type Compartment, StateEffect } from '@codemirror/state'
import type { WorkspaceJournal } from '../../model/workspace-journal'
import type { EditorSnapshot } from '../../model/workspace-tabs'
import type { TextSession } from './text-session'

export interface EditorMemory {
  id: string
  journal: WorkspaceJournal
  initial?: EditorSnapshot
  /** Keep a restored edit in Review drafts when another editor has changed. */
  keepDraft?: () => void
}

/** Register the live document. Read the bytes only at a checkpoint. */
export function rememberEditor(
  view: EditorView,
  session: TextSession,
  slot: Compartment,
  memory?: EditorMemory,
  restore = true,
) {
  if (!memory) return
  const { id, journal } = memory
  const initial = restore ? memory.initial : undefined
  if (initial) session.restore(view, initial)
  // Restore only the history of these exact draft bytes. Older or
  // incompatible history must never prevent recovery of the text.
  if (
    initial?.history &&
    initial.draft &&
    initial.draft.text !== session.disk
  ) {
    try {
      const saved = EditorState.fromJSON(
        {
          doc: view.state.doc.toString(),
          selection: view.state.selection.toJSON(),
          history: JSON.parse(initial.history),
        },
        { extensions: [history()] },
        { history: historyField },
      ).field(historyField)
      view.dispatch({ effects: slot.reconfigure([]) })
      view.dispatch({
        effects: slot.reconfigure([history(), historyField.init(() => saved)]),
      })
    } catch {
      view.dispatch({ effects: slot.reconfigure(history()) })
    }
  }
  let top = initial?.top ?? 0
  let left = initial?.left ?? 0
  const scroll = view.scrollDOM
  const move = () => {
    if (!scroll.clientWidth) return
    top = scroll.scrollTop
    left = scroll.scrollLeft
    journal.changed()
  }
  const show = () => {
    if (!scroll.clientWidth) return
    scroll.scrollTop = top
    scroll.scrollLeft = left
    observer.disconnect()
  }
  const observer = new ResizeObserver(show)
  observer.observe(scroll)
  scroll.addEventListener('scroll', move)
  view.dispatch({
    effects: StateEffect.appendConfig.of(
      EditorView.updateListener.of((update) => {
        if (
          update.docChanged ||
          update.selectionSet ||
          update.startState.lineBreak !== update.state.lineBreak
        )
          journal.changed()
      }),
    ),
  })
  // A backup only reads the state, so it takes an open IME composition as
  // the screen shows it: the text after the composition comes with the next
  // change. A save still waits for the composition (`TextSession.take`).
  const unregister = journal.register(id, () => {
    const { anchor, head } = view.state.selection.main
    const draft = session.draft(view)
    const undo =
      draft && view.state.field(historyField, false)
        ? JSON.stringify(view.state.toJSON({ history: historyField }).history)
        : undefined
    return {
      anchor,
      head,
      top,
      left,
      draft,
      history: undo && undo.length < 262144 ? undo : undefined,
    }
  })
  return () => {
    unregister()
    observer.disconnect()
    scroll.removeEventListener('scroll', move)
  }
}
