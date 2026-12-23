import { isolateHistory } from '@codemirror/commands'
import {
  Text,
  Transaction,
  type ChangeSet,
  type EditorState,
  type Extension,
} from '@codemirror/state'
import { EditorView } from '@codemirror/view'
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

/** An edit of an editor: its changes, and the state after them. */
export interface DocumentEdit {
  changes: ChangeSet
  state: EditorState
}

/** The editors of the documents of the workbench. */
export const EditorDocuments = createContext<
  EditorDocumentHub<DocumentEdit> | undefined
>(undefined)

/**
 * An edit of another editor of the document is no edit of this editor: it
 * goes to no other editor again, and it is not in the undo history of this
 * editor, which keeps only its own edits, mapped through the other ones.
 */
const received = [
  Transaction.remote.of(true),
  Transaction.addToHistory.of(false),
  isolateHistory.of('full'),
]

/** Applies an edit of another editor of the document to `view`. */
function receive(view: EditorView, { changes, state }: DocumentEdit) {
  const separator = state.lineBreak as LineSeparator
  const effects =
    view.state.lineBreak === separator ? [] : [changeSeparator.of(separator)]
  if (view.state.doc.length === changes.length) {
    view.dispatch({ changes, effects, annotations: received })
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
    annotations: received,
  })
}

/**
 * Joins an editor to the other editors of its document: it takes their text
 * now, and each of its own edits, its saves and its compositions reach them.
 *
 * @param view The editable view of the editor now, which a diff makes again
 *   when its layout changes.
 * @returns The extension that each view of the editor needs, and the
 *   removal of the editor.
 */
export function shareDocument(
  hub: EditorDocumentHub<DocumentEdit>,
  key: string,
  session: TextSession,
  view: () => EditorView | null,
): { relay: Extension; leave: () => void } {
  const editor: DocumentEditor<DocumentEdit> = {
    receive: (edit) => {
      const current = view()
      if (current) receive(current, edit)
    },
    snapshot: () => {
      const current = view()
      return current ? session.snapshot(current) : {}
    },
    noteHanded: (text) => session.noteHanded(text),
    composing: () => view()?.compositionStarted ?? false,
  }
  const open = hub.snapshot(key)
  const current = view()
  if (open && current) session.follow(current, open)
  session.peers = {
    composing: () => hub.composing(key, editor),
    handed: (text) => hub.noteSave(key, editor, text),
  }
  const leave = hub.join(key, editor)
  const relay = EditorView.updateListener.of((update) => {
    if (update.view !== view()) return
    for (const transaction of update.transactions)
      if (
        !transaction.annotation(Transaction.remote) &&
        (transaction.docChanged ||
          transaction.startState.lineBreak !== transaction.state.lineBreak)
      )
        hub.relay(key, editor, {
          changes: transaction.changes,
          state: transaction.state,
        })
  })
  return {
    relay,
    leave: () => {
      leave()
      session.peers = { composing: () => false, handed: () => {} }
    },
  }
}
