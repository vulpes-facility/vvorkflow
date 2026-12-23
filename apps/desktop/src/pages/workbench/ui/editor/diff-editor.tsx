import { useEditorSettings } from './use-editor-settings'
import { historyField } from '@codemirror/commands'
import {
  getSearchQuery,
  openSearchPanel,
  searchPanelOpen,
  setSearchQuery,
  type SearchQuery,
} from '@codemirror/search'
import {
  getOriginalDoc,
  MergeView,
  unifiedMergeView,
  updateOriginalDoc,
} from '@codemirror/merge'
import {
  ChangeSet,
  EditorState,
  StateEffect,
  Text,
  type EditorSelection,
} from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import {
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
} from 'react'
import { readPixelToken } from '@/shared/lib'
import {
  changedSpan,
  detectIndent,
  withSeparator,
  type LineSeparator,
} from '@/shared/editor'
import { editorHint, type CodeEditorProps } from './code-editor'
import { revealMatch } from './reveal'
import {
  openSearchPanelQuietly,
  replaceOpen,
  showReplace,
} from './search-panel'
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
import { rememberEditor } from './remember-editor'
import { addDiffDivider } from './diff-divider'
import { keepScroll } from './keep-scroll'
import { TextSession } from './text-session'
import { EditorDocuments, shareDocument } from './shared-document'

/** The props of the diff editor. */
export interface DiffEditorProps extends CodeEditorProps {
  /** The text to compare with, for example the committed version. It is read-only, and a new value never changes the edits. */
  original: string
}

/** The two layouts of the diff. */
type Layout = 'wide' | 'narrow'

/** The views that one layout holds. */
interface Handle {
  layout: Layout
  /** The editable view. */
  main: EditorView
  /** The read-only view of the original: the left side of the wide layout. */
  original?: EditorView
  destroy: () => void
}

/** The control of the editor that has the focus. */
type FocusRole = 'main' | 'original' | 'search'

/** What a layout switch carries to the next layout. */
interface Carry {
  doc: Text
  selection: EditorSelection
  history: unknown
  /** The line separator of the content, which can differ from the one of the disk text during a conflict. */
  separator: LineSeparator
  search?: { query: SearchQuery; replace: boolean }
  focus?: FocusRole
}

/** The text of the original, as lines. The original is only shown, so each line ending is a line break. */
function originalText(value: string) {
  return Text.of(withSeparator(value, '\n').split('\n'))
}

/** The layout for the width of the editor, from the breakpoint `--vv-narrow-max-w`. */
function layoutFor(width: number): Layout {
  return width <= readPixelToken('--vv-narrow-max-w', 640) ? 'narrow' : 'wide'
}

/**
 * A diff editor on CodeMirror 6: `original` at the left and the editable text
 * at the right when the editor is wider than `--vv-narrow-max-w`, and one
 * unified column when it is not.
 *
 * - A changed line has a tint and a mark in the gutter, a plus or a minus, so that color is not the only sign.
 * - Unchanged lines far from a change collapse; `mod+Alt+U` opens the collapsed regions that show.
 * - The layout switch keeps the content, the cursor, the focus, the unsaved edits, the search with its replace row, and the undo history. It waits for the end of an IME composition.
 * - The text follows the same contract as `CodeEditor`: a new `text` never discards unsaved edits.
 */
export function DiffEditor({
  location,
  settingsTree,
  path,
  text,
  version,
  original,
  memory,
  language: mode,
  documentKey,
  readOnly = false,
  platform,
  onDirtyChange,
  onConflictChange,
  onSave,
  ref,
}: DiffEditorProps) {
  const hub = useContext(EditorDocuments)
  const split = useRef(50)
  const paneId = useId()
  const initialMemory = useRef(memory)
  const { wordWrap, tabSize, whitespace } = useEditorSettings(
    settingsTree ?? location?.worktree,
  )
  const host = useRef<HTMLDivElement>(null)
  const area = useRef<HTMLDivElement>(null)
  const hint = useId()
  // A hidden diff has no measured width. Make its restored draft available
  // for Save and Close All before the tab becomes visible.
  const [layout, setLayout] = useState<Layout | undefined>(
    memory?.initial?.draft ? 'narrow' : undefined,
  )
  const handle = useRef<Handle | null>(null)
  const [parts] = useState(createKit)
  const [textSession] = useState(() => {
    const created = new TextSession()
    created.resetHistory = (view) => clearHistory(view, parts)
    return created
  })
  const kit = useRef<Kit>(parts)
  const session = useRef(textSession)
  const carry = useRef<Carry | null>(null)
  const applied = useRef(version)
  const latest = useRef({
    path,
    text,
    version,
    original,
    readOnly,
    platform,
  })
  // Save from either side gives the editable text, and only its changes are edits.
  const hooks = useRef({
    save: () =>
      !latest.current.readOnly &&
      handle.current !== null &&
      session.current.save(handle.current.main),
    changed: (update: { view: EditorView }) => {
      if (update.view === handle.current?.main)
        session.current.check(update.view)
    },
  })

  useEffect(() => {
    latest.current = { path, text, version, original, readOnly, platform }
    session.current.callbacks = { onDirtyChange, onConflictChange, onSave }
  })

  useImperativeHandle(ref, () => ({
    revert(disk) {
      if (!handle.current) return
      // The props bring this version later: it is applied already.
      if (disk) applied.current = disk.version
      session.current.revert(handle.current.main, disk)
    },
    take() {
      return handle.current
        ? session.current.take(handle.current.main)
        : undefined
    },
    reveal(match) {
      if (handle.current) revealMatch(handle.current.main, match)
    },
  }))

  // Choose the layout from the width of the editor. A hidden panel has no
  // width, so a width of 0 changes nothing. While an IME composition is open,
  // a rebuild would destroy the input, so the switch waits until it ends.
  useEffect(() => {
    const element = area.current
    if (!element) return
    let wanted: Layout | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const settle = () => {
      timer = undefined
      if (!wanted) return
      if (handle.current?.main.compositionStarted) {
        timer = setTimeout(settle, 50)
        return
      }
      setLayout(wanted)
    }
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width
      if (width <= 0) return
      wanted = layoutFor(width)
      if (timer === undefined) settle()
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
      clearTimeout(timer)
    }
  }, [])

  // Make the views of the layout.
  useEffect(() => {
    const element = host.current
    if (!element || !layout) return
    const parts = kit.current
    const current = session.current
    const first = latest.current
    const kept = carry.current
    carry.current = null
    // A first build takes the text. A rebuild keeps the content, and the
    // version effect below takes a text that came in the same render.
    if (!kept) {
      current.init(first.text, first.version)
      applied.current = first.version
    }
    const separator = kept?.separator ?? current.separator
    const doc = kept?.doc ?? current.document()
    const selection = kept?.selection
    const originalDoc = originalText(first.original)
    const previousHistory = kept?.history
    const editable = editorExtensions(parts, first.platform, hooks.current, {
      diff: true,
      separator,
      initialHistory:
        previousHistory === undefined
          ? undefined
          : historyField.init(() => previousHistory),
    })
    let made: Handle
    if (layout === 'wide') {
      const merge = new MergeView({
        parent: element,
        a: {
          doc: originalDoc,
          extensions: editorExtensions(parts, first.platform, hooks.current, {
            diff: true,
          }),
        },
        b: {
          doc,
          selection,
          extensions: editable,
        },
        gutter: true,
        highlightChanges: true,
        collapseUnchanged: { margin: 3, minSize: 4 },
      })
      addDiffDivider(merge, split, paneId)
      made = {
        layout,
        main: merge.b,
        original: merge.a,
        destroy: () => merge.destroy(),
      }
    } else {
      const main = new EditorView({
        parent: element,
        state: EditorState.create({
          doc,
          selection,
          extensions: [
            editable,
            unifiedMergeView({
              original: originalDoc,
              mergeControls: false,
              gutter: true,
              highlightChanges: true,
              collapseUnchanged: { margin: 3, minSize: 4 },
            }),
          ],
        }),
      })
      made = { layout, main, destroy: () => main.destroy() }
    }
    made.main.contentDOM.dataset.tabFocus = ''
    handle.current = made
    const forget = rememberEditor(
      made.main,
      current,
      parts.history,
      initialMemory.current,
      !kept,
    )
    // The editable side shows the text of the other editors of the file.
    const shared =
      hub && documentKey
        ? shareDocument(
            hub,
            documentKey,
            current,
            () => made.main,
            parts.history,
          )
        : undefined
    if (shared)
      made.main.dispatch({ effects: StateEffect.appendConfig.of(shared.relay) })
    // The backup put the cursor on the disk text, and a new pane of a dirty
    // file now has the longer text of the open panes: the cursor goes there.
    const initial = kept ? undefined : initialMemory.current?.initial
    if (shared && initial && !initial.draft) current.restore(made.main, initial)
    const views = [made.main, made.original].filter(
      (view): view is EditorView => view !== undefined,
    )
    if (kept) {
      // The search panel, and then the focus, in the new layout. React does
      // not allow a synchronous render inside an effect, and the panel needs
      // one, so this runs right after the effect.
      queueMicrotask(() => {
        if (handle.current !== made) return
        if (kept.search) {
          // Only a search that had the focus takes it back.
          if (kept.focus === 'search') openSearchPanel(made.main)
          else openSearchPanelQuietly(made.main)
          made.main.dispatch({ effects: setSearchQuery.of(kept.search.query) })
          if (kept.search.replace) showReplace(made.main, true)
        }
        if (kept.focus === 'main') made.main.focus()
        else if (kept.focus === 'original') (made.original ?? made.main).focus()
        if (selection)
          made.main.dispatch({
            effects: EditorView.scrollIntoView(selection.main.head, {
              y: 'center',
            }),
          })
      })
    }

    // The scheme changes the class of the root: CodeMirror needs its flag.
    const scheme = new MutationObserver(() => {
      for (const view of views)
        view.dispatch({ effects: parts.scheme.reconfigure(schemeExtension()) })
    })
    scheme.observe(document.documentElement, { attributeFilter: ['class'] })
    const stopScroll = keepScroll(element, () => {
      for (const view of views) view.requestMeasure()
    })

    return () => {
      shared?.leave()
      forget?.()
      stopScroll()
      scheme.disconnect()
      // Remember which control of the editor has the focus. The editor gives
      // it back only when it had it, and never takes it from another region.
      const active = document.activeElement
      let focus: FocusRole | undefined
      if (active && element.contains(active)) {
        if (active.matches('.diff-divider')) focus = 'main'
        else if (made.main.dom.contains(active))
          focus = active.closest('.cm-panels') ? 'search' : 'main'
        else if (made.original?.dom.contains(active)) focus = 'original'
      }
      const state = made.main.state
      carry.current = {
        doc: state.doc,
        selection: state.selection,
        // A pane that does not own the history of its file has none.
        history: state.field(historyField, false),
        separator: state.lineBreak as LineSeparator,
        search: searchPanelOpen(state)
          ? { query: getSearchQuery(state), replace: replaceOpen(made.main) }
          : undefined,
        focus,
      }
      made.destroy()
      handle.current = null
    }
  }, [layout, paneId, hub, documentKey])

  // The platform changes the keys. The content, the selection, and the history stay.
  useEffect(() => {
    const made = handle.current
    if (!made) return
    for (const view of [made.main, made.original])
      view?.dispatch({
        effects: platformEffects(kit.current, platform, hooks.current, {
          diff: true,
        }),
      })
  }, [platform, layout])

  // The name and the access follow the props.
  useEffect(() => {
    const made = handle.current
    if (!made) return
    made.main.dispatch({
      effects: kit.current.access.reconfigure(
        accessExtension({ readOnly, label: path, describedBy: hint }),
      ),
    })
    // The original side is always read-only, and its name follows the path.
    made.original?.dispatch({
      effects: kit.current.access.reconfigure(
        accessExtension({
          readOnly: true,
          label: `${path} (original, read-only)`,
          describedBy: hint,
        }),
      ),
    })
  }, [path, readOnly, hint, layout])

  useEffect(() => {
    let stale = false
    void loadLanguage(path, mode).then((language) => {
      const made = handle.current
      if (stale || !made) return
      for (const view of [made.main, made.original])
        view?.dispatch({ effects: kit.current.language.reconfigure(language) })
    })
    return () => {
      stale = true
    }
  }, [path, mode, layout])

  // A new version of the text from the disk: process each one once. A layout
  // switch in the same render does not lose it, because the version is
  // advanced only here, after the snapshot is processed.
  useEffect(() => {
    const made = handle.current
    if (!made || applied.current === version) return
    applied.current = version
    const next = latest.current.text
    session.current.applyDisk(made.main, next, version)
  }, [version, layout])

  useEffect(() => {
    const indent = indentExtension(detectIndent(latest.current.text), tabSize)
    const made = handle.current
    if (!made) return
    for (const current of [made.main, made.original])
      current?.dispatch({
        effects: [
          kit.current.indent.reconfigure(indent),
          kit.current.wrap.reconfigure(wordWrap ? EditorView.lineWrapping : []),
          kit.current.whitespace.reconfigure(whitespaceExtension(whitespace)),
        ],
      })
  }, [version, tabSize, wordWrap, whitespace, layout])

  // A new original replaces the left side, and never touches the edits.
  useEffect(() => {
    const made = handle.current
    if (!made) return
    const next = originalText(original)
    if (made.original) {
      const span = changedSpan(
        made.original.state.doc.toString(),
        next.toString(),
      )
      if (span)
        made.original.dispatch({
          changes: {
            from: span.from,
            to: span.to,
            insert: Text.of(span.insert.split('\n')),
          },
        })
      return
    }
    const old = getOriginalDoc(made.main.state)
    const span = changedSpan(old.toString(), next.toString())
    if (span)
      made.main.dispatch({
        effects: updateOriginalDoc.of({
          doc: next,
          changes: ChangeSet.of(
            {
              from: span.from,
              to: span.to,
              insert: Text.of(span.insert.split('\n')),
            },
            old.length,
          ),
        }),
      })
  }, [original, layout])

  return (
    <div ref={area} className="h-full min-h-0 bg-editor">
      <div ref={host} data-diff-host className="h-full" />
      <p id={hint} hidden>
        {editorHint}
      </p>
    </div>
  )
}
