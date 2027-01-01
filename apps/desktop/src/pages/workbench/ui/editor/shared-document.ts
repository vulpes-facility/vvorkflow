import {
  history,
  historyField,
  isolateHistory,
  redo,
  redoDepth,
  undo,
  undoDepth,
} from '@codemirror/commands'
import {
  Facet,
  Prec,
  Text,
  Transaction,
  type Compartment,
  type Extension,
  type StateCommand,
} from '@codemirror/state'
import { EditorView, type Command } from '@codemirror/view'
import { createContext } from 'react'
import {
  changedSpan,
  changeSeparator,
  type LineSeparator,
} from '@/shared/editor'
import type {
  DocumentEditor,
  EditorDocumentHub,
} from '../../model/editor-documents'
import type { TextSession } from './text-session'

/** An edit of an editor: its transaction, with the state after it. */
export type DocumentEdit = Transaction

/** The editors of the documents of the workbench. */
export const EditorDocuments = createContext<
  EditorDocumentHub<DocumentEdit> | undefined
>(undefined)

/** Undoes or redoes the edits of the document of an editor, in its owner. */
const documentHistory = Facet.define<
  (redo: boolean) => boolean,
  ((redo: boolean) => boolean) | undefined
>({ combine: (values) => values[0] })

/** Undo of the document of the editor: of each pane of its file. */
export const undoDocument: Command = (view) =>
  view.state.facet(documentHistory)?.(false) ?? undo(view)

/** Redo of the document of the editor: of each pane of its file. */
export const redoDocument: Command = (view) =>
  view.state.facet(documentHistory)?.(true) ?? redo(view)

/**
 * Applies an edit of another editor of the document to `view`. It is no edit
 * of this editor, so it goes to no other editor again. It joins the undo
 * history, which only the owner of the history of the document has, as an
 * edit of its kind (`userEvent`), so that the owner groups the steps as the
 * editor that made them.
 */
function receive(view: EditorView, edit: DocumentEdit) {
  const { changes, state } = edit
  const separator = state.lineBreak as LineSeparator
  const effects =
    view.state.lineBreak === separator ? [] : [changeSeparator.of(separator)]
  const userEvent = edit.annotation(Transaction.userEvent)
  const isolate = edit.annotation(isolateHistory)
  if (view.state.doc.length === changes.length) {
    view.dispatch({
      changes,
      effects,
      annotations: [
        Transaction.remote.of(true),
        ...(userEvent ? [Transaction.userEvent.of(userEvent)] : []),
        ...(isolate ? [isolateHistory.of(isolate)] : []),
      ],
    })
    return
  }
  // The editors show one text, so this does not happen; if it does, the
  // editor takes the text of the other editor, and the changes never apply
  // to a text that they do not fit.
  const span = changedSpan(view.state.doc.toString(), state.doc.toString())
  view.dispatch({
    changes: span && {
      from: span.from,
      to: span.to,
      insert: Text.of(span.insert.split('\n')),
    },
    effects,
    annotations: [
      Transaction.remote.of(true),
      Transaction.addToHistory.of(false),
    ],
  })
}

/**
 * Joins an editor to the other editors of its document. The hub resolves a
 * restored draft before the editors share edits, saves and compositions.
 * An undo or a redo of the editor runs in the editor that owns the history of
 * the document, and the cursor of this editor goes to the edit.
 *
 * @param view The editable view of the editor now, which a diff makes again
 *   when its layout changes.
 * @param slot The compartment of the undo history of the view.
 * @param keepDraft Retain the backup separately if a live edit would replace it.
 * @returns The extension that each view of the editor needs, and the
 *   removal of the editor.
 */
export function shareDocument(
  hub: EditorDocumentHub<DocumentEdit>,
  key: string,
  session: TextSession,
  view: () => EditorView | null,
  slot: Compartment,
  keepDraft?: () => void,
): { relay: Extension; leave: () => void } {
  const run = (command: StateCommand) => {
    const current = view()
    if (!current) return
    let made: Transaction | undefined
    command({
      state: current.state,
      dispatch: (transaction) => {
        made = transaction
        current.dispatch(transaction)
      },
    })
    return made
  }
  const editor: DocumentEditor<DocumentEdit> = {
    receive: (edit) => {
      const current = view()
      if (current) receive(current, edit)
    },
    snapshot: () => {
      const current = view()
      return current ? session.snapshot(current) : {}
    },
    follow: (snapshot) => {
      const current = view()
      if (current) session.follow(current, snapshot)
    },
    noteHanded: (text) => session.noteHanded(text),
    composing: () => view()?.compositionStarted ?? false,
    undo: (back) => run(back ? redo : undo),
    history: () => view()?.state.field(historyField, false),
    depth: () => {
      const state = view()?.state
      return state ? undoDepth(state) + redoDepth(state) : 0
    },
    own: (kept) =>
      view()?.dispatch({
        effects: slot.reconfigure(
          kept ? [history(), historyField.init(() => kept)] : history(),
        ),
      }),
    disown: () => view()?.dispatch({ effects: slot.reconfigure([]) }),
  }
  // Each editor takes a new text of the disk itself; only the owner of the
  // history clears it.
  const resetHistory = session.resetHistory
  session.resetHistory = (target) => {
    if (hub.owns(key, editor)) resetHistory(target)
  }
  session.peers = {
    composing: () => hub.composing(key, editor),
    handed: (text) => hub.noteSave(key, editor, text),
  }
  const leave = hub.join(key, editor, keepDraft)
  const step = (back: boolean) => {
    const edit = hub.undo(key, back)
    const target = view()
    if (!edit || !target) return !!edit
    // The owner restores its own selection; another pane shows the end of
    // the edit, as after an undo in VS Code.
    if (!hub.owns(key, editor)) {
      let end = 0
      edit.changes.iterChangedRanges((_fromA, _toA, _fromB, toB) => {
        end = toB
      })
      target.dispatch({
        selection: { anchor: Math.min(end, target.state.doc.length) },
        scrollIntoView: true,
      })
    }
    return true
  }
  const relay = [
    documentHistory.of(step),
    // An undo of the input of the system, as from the Edit menu of macOS,
    // before the history of the view takes it.
    Prec.highest(
      EditorView.domEventHandlers({
        beforeinput: (event) => {
          if (
            event.inputType !== 'historyUndo' &&
            event.inputType !== 'historyRedo'
          )
            return false
          event.preventDefault()
          return step(event.inputType === 'historyRedo')
        },
      }),
    ),
    EditorView.updateListener.of((update) => {
      if (update.view !== view()) return
      for (const transaction of update.transactions)
        if (
          !transaction.annotation(Transaction.remote) &&
          (transaction.docChanged ||
            transaction.startState.lineBreak !== transaction.state.lineBreak)
        )
          hub.relay(key, editor, transaction)
    }),
  ]
  return {
    relay,
    leave: () => {
      leave()
      session.resetHistory = resetHistory
      session.peers = { composing: () => false, handed: () => {} }
    },
  }
}
