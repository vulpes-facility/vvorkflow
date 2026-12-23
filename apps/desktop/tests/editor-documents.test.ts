import { history, undo } from '@codemirror/commands'
import {
  Compartment,
  EditorState,
  StateEffect,
  Text,
  Transaction,
  type TransactionSpec,
} from '@codemirror/state'
import { EditorView, type ViewUpdate } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import {
  separatorExtension,
  separatorHistory,
} from '../src/shared/editor/editor-separator.ts'
import {
  EditorDocumentHub,
  type DocumentEditor,
} from '../src/pages/workbench/model/editor-documents.ts'
import {
  shareDocument,
  type DocumentEdit,
} from '../src/pages/workbench/ui/editor/shared-document.ts'
import { TextSession } from '../src/pages/workbench/ui/editor/text-session.ts'
import { LiveDocuments } from '../src/pages/workbench/model/tab-actions.ts'

describe('the hub of the documents', () => {
  const member = (name: string, log: string[]): DocumentEditor<string> => ({
    receive: (edit) => log.push(`${name}:${edit}`),
    snapshot: () => ({ draft: { text: name, expected: 'v1' } }),
    noteHanded: (text) => log.push(`${name} handed ${text}`),
    composing: () => name === 'b',
  })

  it('gives an edit, a save and a composition to the other editors of the document only', () => {
    const hub = new EditorDocumentHub<string>()
    const log: string[] = []
    const a = member('a', log)
    const b = member('b', log)
    const other = member('other', log)
    hub.join('one', a)
    const leave = hub.join('one', b)
    hub.join('two', other)
    hub.relay('one', a, 'x')
    hub.noteSave('one', b, 'saved')
    expect(log).toEqual(['b:x', 'a handed saved'])
    expect(hub.composing('one', a)).toBe(true)
    expect(hub.composing('one', b)).toBe(false)
    expect(hub.snapshot('one', b)).toEqual({
      draft: { text: 'a', expected: 'v1' },
    })
    leave()
    hub.relay('one', a, 'y')
    expect(log).toEqual(['b:x', 'a handed saved'])
    expect(hub.snapshot('three')).toBeUndefined()
  })
})

/**
 * A pane of a file with no DOM: a state with the separator and the history
 * of the editors, which calls `check` and the update listeners after each
 * change, as the view and the kit do. It joins the hub as the code editor
 * does.
 */
function pane(hub: EditorDocumentHub<DocumentEdit>, disk: string) {
  const separator = new Compartment()
  const session = new TextSession()
  const events: string[] = []
  session.callbacks = {
    onDirtyChange: (dirty) => events.push(`dirty:${dirty}`),
    onConflictChange: (conflict) => events.push(`conflict:${conflict}`),
  }
  // A text is its own version here.
  session.init(disk, disk)
  const view = {
    compositionStarted: false,
    state: EditorState.create({
      doc: session.document(),
      extensions: [
        history(),
        separator.of(separatorExtension(session.separator)),
        separatorHistory(separator),
      ],
    }),
    dispatch(...specs: (TransactionSpec | Transaction)[]) {
      const transaction =
        specs[0] instanceof Transaction
          ? specs[0]
          : this.state.update(...(specs as TransactionSpec[]))
      this.state = transaction.state
      if (
        transaction.docChanged ||
        transaction.startState.lineBreak !== transaction.state.lineBreak
      )
        session.check(this as unknown as EditorView)
      for (const listener of transaction.state.facet(EditorView.updateListener))
        listener({
          view: this,
          transactions: [transaction],
        } as unknown as ViewUpdate)
    },
  }
  view.dispatch = view.dispatch.bind(view)
  const editor = view as unknown as EditorView
  const shared = shareDocument(hub, 'tree\0a.txt', session, () => editor)
  editor.dispatch({ effects: StateEffect.appendConfig.of(shared.relay) })
  const last = (kind: string) =>
    events.filter((event) => event.startsWith(kind)).at(-1)
  return {
    session,
    view,
    editor,
    leave: shared.leave,
    text: () => view.state.sliceDoc(),
    dirty: () => last('dirty:') === 'dirty:true',
    conflict: () => last('conflict:') === 'conflict:true',
    type(at: number | 'end', insert: string) {
      const from = at === 'end' ? view.state.doc.length : at
      editor.dispatch({ changes: { from, insert }, userEvent: 'input.type' })
    },
    undo: () =>
      undo({ state: view.state, dispatch: (tr) => view.dispatch(tr) }),
    disk: (text: string) => session.applyDisk(editor, text, text),
  }
}

describe('the panes of one file', () => {
  it('show each edit of a pane in the other pane, and each pane undoes only its own edits', () => {
    const hub = new EditorDocumentHub<DocumentEdit>()
    const left = pane(hub, 'one\ntwo\n')
    const right = pane(hub, 'one\ntwo\n')
    left.type('end', 'three\n')
    expect(right.text()).toBe('one\ntwo\nthree\n')
    expect(right.dirty()).toBe(true)
    // The edit of the left pane is not in the history of the right pane.
    expect(right.undo()).toBe(false)
    right.type(0, '// ')
    expect(left.text()).toBe('// one\ntwo\nthree\n')
    expect(left.undo()).toBe(true)
    expect(left.text()).toBe('// one\ntwo\n')
    expect(right.text()).toBe('// one\ntwo\n')
    expect(right.undo()).toBe(true)
    expect(left.text()).toBe('one\ntwo\n')
    expect([left.dirty(), right.dirty()]).toEqual([false, false])
  })

  it('give a new pane the unsaved edits and the version that they started from', () => {
    const hub = new EditorDocumentHub<DocumentEdit>()
    const left = pane(hub, 'one\n')
    left.type('end', 'two\n')
    const right = pane(hub, 'one\n')
    expect(right.text()).toBe('one\ntwo\n')
    expect(right.dirty()).toBe(true)
    expect(right.session.take(right.editor)).toEqual({
      text: 'one\ntwo\n',
      expected: 'one\n',
    })
    // The text of the other pane is no edit of the new pane.
    expect(right.undo()).toBe(false)
  })

  it('take a save of one pane as the answer to the save in each pane, with the edits after it', () => {
    const hub = new EditorDocumentHub<DocumentEdit>()
    const left = pane(hub, 'one\n')
    const right = pane(hub, 'one\n')
    left.type('end', 'two\n')
    const saved = left.session.take(left.editor)!
    right.type('end', 'three\n')
    left.disk(saved.text)
    right.disk(saved.text)
    expect([left.conflict(), right.conflict()]).toEqual([false, false])
    expect([left.dirty(), right.dirty()]).toEqual([true, true])
    expect(left.text()).toBe('one\ntwo\nthree\n')
  })

  it('keep their text while one pane composes, and tell the conflict in each', () => {
    const hub = new EditorDocumentHub<DocumentEdit>()
    const left = pane(hub, 'one\n')
    const right = pane(hub, 'one\n')
    right.view.compositionStarted = true
    left.disk('other\n')
    right.disk('other\n')
    expect([left.text(), right.text()]).toEqual(['one\n', 'one\n'])
    expect([left.conflict(), right.conflict()]).toEqual([true, true])
  })

  it('give a revert, with its line breaks, to the other pane', () => {
    const hub = new EditorDocumentHub<DocumentEdit>()
    const left = pane(hub, 'one\n')
    const right = pane(hub, 'one\n')
    left.type('end', 'two\n')
    left.session.revert(left.editor, { text: 'a\r\nb\r\n', version: 'v2' })
    right.disk('a\r\nb\r\n')
    expect(right.text()).toBe('a\r\nb\r\n')
    expect(right.view.state.lineBreak).toBe('\r\n')
    expect([left.dirty(), right.dirty()]).toEqual([false, false])
  })

  it('give a pane the whole text when an edit does not fit its text', () => {
    const hub = new EditorDocumentHub<DocumentEdit>()
    const left = pane(hub, 'one\n')
    const right = pane(hub, 'one\n')
    right.editor.dispatch({
      changes: { from: 0, insert: 'lost ' },
      annotations: Transaction.remote.of(true),
    })
    left.type('end', 'two\n')
    expect(right.text()).toBe('one\ntwo\n')
  })

  it('stop at the close of a pane', () => {
    const hub = new EditorDocumentHub<DocumentEdit>()
    const left = pane(hub, 'one\n')
    const right = pane(hub, 'one\n')
    left.leave()
    left.type('end', 'two\n')
    expect(right.text()).toBe('one\n')
  })
})

describe('the text of a Markdown preview', () => {
  it('stays while one editor of the file is open', () => {
    const documents = new LiveDocuments()
    const first = Text.of(['one'])
    const second = Text.of(['two'])
    const closeLeft = documents.hold('tree\0a.md', first)
    const closeRight = documents.hold('tree\0a.md', first)
    documents.publish('tree\0a.md', second)
    closeLeft()
    closeLeft()
    expect(documents.read('tree\0a.md')).toBe(second)
    closeRight()
    expect(documents.read('tree\0a.md')).toBeUndefined()
    documents.publish('tree\0a.md', first)
    expect(documents.read('tree\0a.md')).toBeUndefined()
  })
})
