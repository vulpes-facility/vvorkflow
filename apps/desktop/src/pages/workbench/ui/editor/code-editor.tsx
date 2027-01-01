import { isMarkdown } from '@/shared/markdown'
import { useEditorSettings } from './use-editor-settings'
import { changedLines } from './changed-lines'
import { LineHistory } from '../source-control/history'
import type { Attribution } from '@/shared/api'
import { TabActions } from '../../model/tab-actions'
import { lineBlame, type BlameTarget } from './line-blame'
import { ChangesContext } from '../../model/changes'
import { shortcutOf } from '../../model/shortcuts'
import { PanelState } from '../ports'
import { Compartment, EditorState, StateEffect } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import {
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from 'react'
import { formatShortcut, type Platform } from '@/shared/lib'
import { detectIndent } from '@/shared/editor'
import {
  accessExtension,
  clearHistory,
  createKit,
  editorExtensions,
  indentExtension,
  whitespaceExtension,
  loadLanguage,
  platformEffects,
  schemeExtension,
  type Kit,
} from './editor-kit'
import { rememberEditor, type EditorMemory } from './remember-editor'
import { keepScroll } from './keep-scroll'
import { revealMatch, type Reveal } from './reveal'
import { TextSession, type SaveText } from './text-session'
import { EditorDocuments, shareDocument } from './shared-document'

/** What the owner of an editor can ask of it. */
export interface EditorHandle {
  /**
   * Replaces the content with the last `text` of the props, or with a new
   * text of the disk and its version, which the props then give, and ends the
   * conflict. The change is in the undo history.
   */
  revert(disk?: { text: string; version: string }): void
  /**
   * Gives the content for a save, as mod+S gives it to `onSave`, without a
   * call of `onSave`. Returns undefined while an IME composition is open.
   */
  take(): SaveText | undefined
  /** Selects a match, scrolls to it, and takes the focus. */
  reveal(match: Reveal): void
}

/** The props of the code editor. */
export interface CodeEditorProps {
  settingsTree?: string
  location?: Pick<BlameTarget, 'panel' | 'worktree'>
  blame?: BlameTarget
  language?: string
  /**
   * The key of the document of the file (`documentKey`): the editors of one
   * key show one text, and a Markdown preview of the file reads it.
   */
  documentKey?: string
  memory?: EditorMemory
  /** The path of the file, relative to its worktree, such as `src/app.ts`. Its name picks the language. */
  path: string
  /**
   * The text of the file, as it is on the disk. The editor reads it when it mounts, and again when `version` changes.
   * The content keeps the line breaks of the text, byte for byte: LF, CRLF, or a mix.
   */
  text: string
  /**
   * A value that changes when `text` comes new from the disk.
   * While the content has no unsaved edits, the editor then replaces its content, and keeps the cursor and the scroll position where it can.
   * While the content has unsaved edits, or an IME composition is open, the editor keeps the content, takes the new `text` as the text of the disk, and calls `onConflictChange(true)`.
   */
  version: string
  /** When true, the content takes no input. The editor still takes the focus and the selection. */
  readOnly?: boolean
  platform: Platform
  /** Called when the content first differs from `text`, and when it is equal to it again. */
  onDirtyChange?: (dirty: boolean) => void
  /**
   * Called with true when a new `text` comes while the content has unsaved edits, and the content differs from it.
   * Called with false when the content is equal to the text again, or after `revert()`.
   */
  onConflictChange?: (conflict: boolean) => void
  /**
   * Called on mod+S with the content, byte for byte with the line breaks of
   * `text`, and the `version` of the disk text that the content started
   * from. It is not called while an IME composition is open.
   */
  onSave?: (text: string, expected: string) => void
  /** The handle of the editor. */
  ref?: Ref<EditorHandle>
}

/** The words that tell the way out of the editor. */
export const editorHint =
  'The editor takes the Tab key. Press Escape, then Tab, to move to the next control. Press F6 to move the focus out of the editor.'

/**
 * A code editor on CodeMirror 6, for one file.
 *
 * - It shows the text with the language of the file name, line numbers, bracket matching, undo, multiple selections, and search with `mod+F`.
 * - It keeps the line breaks of the text, and the indentation that the text uses (2 spaces when it shows none).
 * - The keyboard can leave it: F6 and Shift+F6 reach the window, and Escape then Tab moves the focus on.
 * - A new `text` from the disk never discards unsaved edits (see `version`).
 */
export function CodeEditor({
  location,
  settingsTree,
  blame,
  path,
  text,
  version,
  memory,
  language: mode,
  documentKey,
  readOnly = false,
  platform,
  onDirtyChange,
  onConflictChange,
  onSave,
  ref,
}: CodeEditorProps) {
  const [navigationSlot] = useState(() => new Compartment())
  const [blameSlot] = useState(() => new Compartment())
  const { git, panel, worktree } = blame ?? {}
  const changes = useContext(ChangesContext)
  const historyKey = shortcutOf(
    'line-history',
    platform,
    useContext(PanelState).hotkeys,
  )
  const historyShortcut = historyKey ? formatShortcut(historyKey, platform) : ''
  const { documents, openChanges, review, navigation } = useContext(TabActions)
  const hub = useContext(EditorDocuments)
  const [note, inspect] = useState<Attribution>()
  const initialMemory = useRef(memory)
  const { wordWrap, tabSize, whitespace } = useEditorSettings(
    settingsTree ?? location?.worktree,
  )
  const host = useRef<HTMLDivElement>(null)
  const hint = useId()
  const view = useRef<EditorView | null>(null)
  const [parts] = useState(createKit)
  const [textSession] = useState(() => {
    const created = new TextSession()
    created.resetHistory = (view) => clearHistory(view, parts)
    return created
  })
  const kit = useRef<Kit>(parts)
  const session = useRef(textSession)
  const applied = useRef(version)
  const latest = useRef({ path, text, version, readOnly, platform })
  const hooks = useRef({
    save: (target: EditorView) =>
      !latest.current.readOnly && session.current.save(target),
    changed: (update: { view: EditorView }) =>
      session.current.check(update.view),
  })

  useEffect(() => {
    latest.current = { path, text, version, readOnly, platform }
    session.current.callbacks = { onDirtyChange, onConflictChange, onSave }
  })

  useImperativeHandle(ref, () => ({
    revert(disk) {
      if (!view.current) return
      // The props bring this version later: it is applied already.
      if (disk) applied.current = disk.version
      session.current.revert(view.current, disk)
    },
    take() {
      return view.current ? session.current.take(view.current) : undefined
    },
    reveal(match) {
      if (view.current) revealMatch(view.current, match)
    },
  }))

  // Make the view once. A new platform reconfigures it, and does not make it again.
  useEffect(() => {
    const element = host.current
    if (!element) return
    const first = latest.current
    const current = session.current
    const parts = kit.current
    current.init(first.text, first.version)
    applied.current = first.version
    const created = new EditorView({
      parent: element,
      state: EditorState.create({
        doc: current.document(),
        extensions: [
          navigationSlot.of([]),
          blameSlot.of([]),
          editorExtensions(parts, first.platform, hooks.current, {
            separator: current.separator,
          }),
        ],
      }),
    })
    created.contentDOM.dataset.tabFocus = ''
    view.current = created
    const forget = rememberEditor(
      created,
      current,
      parts.history,
      initialMemory.current,
    )
    // The panes of the file show one text.
    const shared =
      hub && documentKey
        ? shareDocument(
            hub,
            documentKey,
            current,
            () => view.current,
            parts.history,
            initialMemory.current?.keepDraft,
          )
        : undefined
    if (shared)
      created.dispatch({ effects: StateEffect.appendConfig.of(shared.relay) })
    // The backup put the cursor on the disk text, and a new pane of a dirty
    // file now has the longer text of the open panes: the cursor goes there.
    const initial = initialMemory.current?.initial
    if (shared && initial && !initial.draft) current.restore(created, initial)

    // A Markdown preview of the file shows the text of its editors.
    const release =
      documentKey && documents && isMarkdown(first.path)
        ? documents.hold(documentKey, created.state.doc)
        : undefined
    if (release && documentKey)
      created.dispatch({
        effects: StateEffect.appendConfig.of(
          EditorView.updateListener.of((update) => {
            if (update.docChanged)
              documents?.publish(documentKey, update.state.doc)
          }),
        ),
      })
    // The scheme changes the class of the root: CodeMirror needs its flag.
    const scheme = new MutationObserver(() =>
      created.dispatch({
        effects: parts.scheme.reconfigure(schemeExtension()),
      }),
    )
    scheme.observe(document.documentElement, { attributeFilter: ['class'] })
    const stopScroll = keepScroll(element, () => created.requestMeasure())

    return () => {
      release?.()
      shared?.leave()
      forget?.()
      stopScroll()
      scheme.disconnect()
      created.destroy()
      view.current = null
    }
  }, [documents, documentKey, hub, blameSlot, navigationSlot])

  const tree = location?.worktree
  const tab = location?.panel
  useEffect(() => {
    const target = view.current
    if (!navigation || !tab || !tree || !target) return
    const visit = (jump: boolean) => {
      if (!tab.isActive) return
      const { doc, selection } = target.state
      const head = selection.main.head
      const line = doc.lineAt(head)
      navigation.visit(
        { worktree: tree, path, line: line.number, column: head - line.from },
        jump,
      )
    }
    const active = tab.onDidActiveChange((e) => {
      if (e.isActive) visit(false)
    })
    target.dispatch({
      effects: navigationSlot.reconfigure(
        EditorView.updateListener.of((u) => {
          if (u.selectionSet || (u.focusChanged && u.view.hasFocus)) {
            const prev = u.startState.doc.lineAt(
              u.startState.selection.main.head,
            )
            const next = u.state.doc.lineAt(u.state.selection.main.head)
            visit(
              u.selectionSet &&
                !u.docChanged &&
                (Math.abs(prev.number - next.number) > 1 ||
                  u.transactions.some(
                    (tr) =>
                      !tr.isUserEvent('select') ||
                      tr.isUserEvent('select.pointer'),
                  )),
            )
          }
        }),
      ),
    })
    visit(false)
    return () => active.dispose()
  }, [navigationSlot, navigation, tab, tree, path, documents, documentKey])

  useEffect(() => {
    const target = view.current
    if (!target) return
    const plugin =
      git && panel && worktree
        ? [
            changedLines({ git, panel, worktree }, path, changes, () =>
              openChanges?.(worktree, path),
            ),
            lineBlame(
              { git, panel, worktree },
              path,
              changes,
              inspect,
              () => ({
                version: latest.current.version,
                contents: session.current.draft(target)?.text,
              }),
              historyShortcut,
            ),
          ]
        : []
    target.dispatch({ effects: blameSlot.reconfigure(plugin) })
  }, [
    blameSlot,
    git,
    panel,
    worktree,
    path,
    changes,
    openChanges,
    documents,
    documentKey,
    historyShortcut,
  ])

  // The platform changes the keys. The content, the selection, and the history stay.
  useEffect(() => {
    view.current?.dispatch({
      effects: platformEffects(kit.current, platform, hooks.current),
    })
  }, [platform])

  // The name and the access follow the props.
  useEffect(() => {
    view.current?.dispatch({
      effects: kit.current.access.reconfigure(
        accessExtension({ readOnly, label: path, describedBy: hint }),
      ),
    })
  }, [path, readOnly, hint])

  useEffect(() => {
    let stale = false
    void loadLanguage(path, mode).then((language) => {
      const current = view.current
      if (stale || !current) return
      current.dispatch({ effects: kit.current.language.reconfigure(language) })
    })
    return () => {
      stale = true
    }
  }, [path, mode])

  // A new version of the text from the disk: process each one once.
  useEffect(() => {
    const current = view.current
    if (!current || applied.current === version) return
    applied.current = version
    const next = latest.current.text
    session.current.applyDisk(current, next, version)
  }, [version])

  useEffect(() => {
    const indent = indentExtension(detectIndent(latest.current.text), tabSize)
    const current = view.current
    current?.dispatch({
      effects: [
        kit.current.indent.reconfigure(indent),
        kit.current.wrap.reconfigure(wordWrap ? EditorView.lineWrapping : []),
        kit.current.whitespace.reconfigure(whitespaceExtension(whitespace)),
      ],
    })
  }, [version, tabSize, wordWrap, whitespace])

  return (
    <div className="h-full min-h-0 bg-editor">
      <div ref={host} className="h-full" />
      {note && git && worktree && review && (
        <LineHistory
          tree={worktree}
          source={git}
          note={note}
          open={review}
          close={() => inspect(undefined)}
          path={path}
        />
      )}
      <p id={hint} hidden>
        {editorHint}
      </p>
    </div>
  )
}
