import { useQuery, useQueryClient } from '@tanstack/react-query'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { LanguageDescription, indentUnit } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, keymap, lineNumbers } from '@codemirror/view'
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react'
import type { FileText, WorktreeWatch } from '@/shared/api'
import {
  detectIndent,
  detectLineSeparator,
  editorTheme,
  replaceEditorText,
  fromDisk,
  indentUnitText,
  separatorExtension,
  separatorHistory,
  tabSize,
} from '@/shared/editor'
import { ALargeSmall, Eye, Pencil, Undo2 } from 'lucide-react'
import { isMarkdown } from '@/shared/markdown'
import { MarkdownFile } from './markdown-file'
import { Button } from '@/shared/ui'
import { sameFile, type DraftBook, type FileRef } from '../model/drafts'
import { linkedEntry, type LinkedEntry } from '../model/document-link'
import { useNarrowPhone } from '../model/narrow'
import { workspaceKey } from '../model/keyboard'
import { usePorts } from '../model/ports'
import { textQuery } from '../model/queries'
import { useFileTextZoom } from '../model/text-zoom'
import {
  Failure,
  IconAction,
  MoreAction,
  MoreOptions,
  Note,
  TopBar,
  ZoomBar,
} from './controls'
import { usePinchZoom } from './pinch-zoom'
import { SelectionMenu } from './selection-menu'
import { textPlace } from './text-place'
import { relativeName, useActiveEngine } from '@/shared/lib'

/**
 * A new text from the PC replaces a clean buffer only, by the rule of the
 * desktop editor (`docs/conventions/design.md`, "Editor", rule 8): an open
 * IME composition is an unsaved edit, so the content stays and becomes a
 * draft of the version it came from. Each edit names that version, so an
 * edit never takes a new version without its text.
 */
function Source({
  name,
  hidden,
  text,
  version,
  readOnly,
  change,
  reveal,
  font,
  zoom,
}: {
  name: string
  hidden: boolean
  text: string
  /** The version of the file that `text` comes from. */
  version: string
  readOnly: boolean
  change: (text: string, base: string) => void
  /** The place that the editor opens at, such as a match of a search. */
  reveal?: Place
  /** The font of the zoom of the text (docs/architecture/android.md, "Text size"). */
  font: CSSProperties
  /** Takes a step of the zoom, for a pinch. */
  zoom: (step: 1 | -1) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | undefined>(undefined)
  const [keep] = useState(textPlace)
  usePinchZoom(host, zoom)
  const displayed = useRef(text)
  // The version that the content of the editor comes from.
  const base = useRef(version)
  const [access] = useState(() => new Compartment())
  const [wrapping] = useState(() => new Compartment())
  const { settings } = usePorts()
  const wrap = useSyncExternalStore(
    settings.subscribe,
    () => settings.snapshot().editorWordWrap,
  )
  const edit = useEffectEvent(change)
  const initial = useEffectEvent(() => ({ text, version, reveal, wrap }))
  useEffect(() => {
    if (!host.current) return
    const { text: doc, version: from, reveal: place, wrap: wrapped } = initial()
    displayed.current = doc
    base.current = from
    const syntax = new Compartment()
    const separator = new Compartment()
    const indent = detectIndent(doc)
    const editor = new EditorView({
      parent: host.current,
      doc,
      extensions: [
        editorTheme,
        keep.extension,
        access.of([]),
        lineNumbers(),
        wrapping.of(wrapped ? EditorView.lineWrapping : []),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        indentUnit.of(indentUnitText(indent)),
        EditorState.tabSize.of(tabSize(indent)),
        separator.of(separatorExtension(detectLineSeparator(doc) ?? '\n')),
        separatorHistory(separator),
        EditorView.contentAttributes.of({
          'aria-label': name,
          tabindex: '0',
          spellcheck: 'false',
          autocorrect: 'off',
          autocapitalize: 'none',
        }),
        syntax.of([]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && update.view === view.current) {
            displayed.current = update.state.sliceDoc()
            if (!update.transactions.some((t) => t.annotation(fromDisk)))
              edit(displayed.current, base.current)
          }
        }),
      ],
    })
    view.current = editor
    if (place) {
      // The cursor goes to the place, in the middle of the view; the editor
      // takes no focus, so the soft keyboard stays closed.
      const { doc } = editor.state
      const line = doc.line(Math.min(Math.max(place.line, 1), doc.lines))
      const at = line.from + Math.min(place.column, line.length)
      editor.dispatch({
        selection: { anchor: at },
        effects: EditorView.scrollIntoView(at, { y: 'center' }),
      })
    }
    const language = LanguageDescription.matchFilename(languages, name)
    void language
      ?.load()
      .then((extension) => {
        if (view.current === editor)
          editor.dispatch({ effects: syntax.reconfigure(extension) })
      })
      .catch(() => {})
    return () => {
      view.current = undefined
      editor.destroy()
    }
  }, [name, access, keep, wrapping])
  useEffect(() => {
    const editor = view.current
    if (!editor) return
    const wrapped = wrapping.get(editor.state) === EditorView.lineWrapping
    if (wrapped === wrap) return
    editor.dispatch({
      effects: wrapping.reconfigure(wrap ? EditorView.lineWrapping : []),
    })
  }, [wrapping, wrap])
  useEffect(() => {
    view.current?.dispatch({
      effects: access.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
        EditorView.contentAttributes.of({ 'aria-readonly': String(readOnly) }),
      ]),
    })
  }, [name, access, readOnly])
  useEffect(() => {
    const editor = view.current
    if (!editor) return
    if (displayed.current === text) {
      base.current = version
    } else if (editor.compositionStarted) {
      edit(displayed.current, base.current)
    } else {
      replaceEditorText(editor, text)
      displayed.current = text
      base.current = version
    }
  }, [text, version])
  // A new font size changes the height of each line, also while the preview
  // hides the editor.
  const wasHidden = useRef(hidden)
  useEffect(() => {
    const shownAgain = wasHidden.current && !hidden
    wasHidden.current = hidden
    if (!hidden && view.current) keep.refit(view.current, shownAgain)
  }, [font, hidden, keep, wrap])
  return (
    <>
      <div
        ref={host}
        hidden={hidden}
        style={font}
        className="min-h-0 flex-1 touch-pan-x touch-pan-y overflow-hidden select-text"
      />
      {!hidden && (
        <SelectionMenu
          host={host}
          current={() => {
            const editor = view.current
            if (!editor || editor.composing) return
            return {
              input: editor.contentDOM,
              at: (point) => editor.posAtCoords(point),
              select: (anchor, head) => {
                if (anchor <= editor.state.doc.length && !editor.composing)
                  editor.dispatch({ selection: { anchor, head } })
              },
              selectAll: () =>
                editor.dispatch({
                  selection: { anchor: 0, head: editor.state.doc.length },
                }),
              selection: () => {
                const { from, to } = editor.state.selection.main
                return editor.state.sliceDoc(from, to)
              },
            }
          }}
        />
      )}
    </>
  )
}

/** A place in a file: the line from 1, and the column in UTF-16 code units from 0. */
export interface Place {
  line: number
  column: number
}

export function FileEditor({
  file,
  reveal,
  worktrees,
  openEntry,
  confirmLink,
  book,
  readOnly,
  watch,
  back,
  busy,
  lock,
  offline,
}: {
  file: FileRef
  /** The place that the editor opens at. */
  reveal?: Place
  /** The open worktrees, which a link of a document can lead to. */
  worktrees: readonly string[]
  openEntry: (entry: LinkedEntry) => void
  confirmLink: (url: string) => void
  book: DraftBook
  readOnly: boolean
  watch: WorktreeWatch
  back: () => void
  busy: boolean
  lock: (value: boolean) => void
  offline: boolean
}) {
  const { worktree, path } = file
  const name = relativeName(path)
  const cache = useQueryClient()
  const ports = usePorts()
  const diskQuery = textQuery(ports, useActiveEngine(), watch, worktree, path)
  const disk = useQuery({ ...diskQuery, enabled: !offline })
  const drafts = useSyncExternalStore(book.subscribe, book.snapshot)
  const draft = drafts.find((d) => sameFile(file, d))
  const [error, setError] = useState<unknown>()
  const [preview, setPreview] = useState(false)
  const page = useRef<HTMLDivElement>(null)
  const keyboardSwitch = useRef(false)
  useEffect(() => {
    if (!keyboardSwitch.current) return
    keyboardSwitch.current = false
    const selector = preview ? '[aria-label="Markdown preview"]' : '.cm-content'
    const focus = () => {
      const target = page.current?.querySelector<HTMLElement>(selector)
      target?.focus({ preventScroll: true })
      return !!target
    }
    if (!page.current || focus()) return
    const observer = new MutationObserver(() => {
      if (focus()) observer.disconnect()
    })
    observer.observe(page.current, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [preview])
  const [discard, setDiscard] = useState(false)
  // One text size for the editor, the preview and the diff of this device.
  const textZoom = useFileTextZoom()
  const [sizing, setSizing] = useState(false)
  const more = useRef<HTMLButtonElement>(null)
  const shown = useRef(true)
  useEffect(() => {
    shown.current = true
    return () => {
      shown.current = false
    }
  }, [])
  const narrow = useNarrowPhone()
  const conflict = draft && disk.data && draft.version !== disk.data.version
  const text = draft?.text ?? disk.data?.text
  const version = draft?.version ?? disk.data?.version
  // Preview and Edit switch the views of a Markdown file.
  const switchView = isMarkdown(path)
    ? {
        label: preview ? 'Edit' : 'Preview',
        icon: preview ? Pencil : Eye,
        action: () => setPreview(!preview),
        disabled: text === undefined || discard,
      }
    : undefined
  function change(next: string, base: string) {
    if (readOnly) return
    book.update(
      file,
      !busy && next === disk.data?.text
        ? undefined
        : { text: next, version: base },
    )
    setError(undefined)
  }
  async function save() {
    if (
      readOnly ||
      !draft ||
      !disk.data ||
      conflict ||
      busy ||
      offline ||
      discard
    )
      return
    lock(true)
    setError(undefined)
    const { text, version } = draft
    await Promise.resolve()
      .then(() => ports.engine.writeFile(worktree, path, text, version))
      .then(async (written) => {
        const saved: FileText = { version: written, text }
        await cache.cancelQueries({ queryKey: diskQuery.queryKey })
        cache.setQueryData(diskQuery.queryKey, saved)
        book.saved(file, saved)
        await book.flush()
        void disk.refetch()
      })
      .catch((e: unknown) => {
        setError(e)
        void disk.refetch()
      })
      .finally(() => lock(false))
  }
  function openPath(link: string) {
    setError(undefined)
    linkedEntry(ports.engine.locateLinks, file, link, worktrees).then(
      (found) => {
        // The user can leave the document before the answer.
        if (!shown.current) return
        if (sameFile(file, found)) setPreview(false)
        else openEntry(found)
      },
      (e: unknown) => {
        if (shown.current) setError(e)
      },
    )
  }
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- The editor and preview pass file shortcuts to their common parent.
    <div
      ref={page}
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          (event.target as Element).closest(
            'input,textarea,select,[role="dialog"]',
          )
        )
          return
        const command = workspaceKey(event.nativeEvent)
        if (command === 'save') void save()
        else if (command === 'preview' && switchView && !switchView.disabled) {
          keyboardSwitch.current = true
          switchView.action()
        } else return
        event.preventDefault()
      }}
    >
      <TopBar
        back={back}
        title={name}
        detail={draft ? 'Unsaved changes' : path}
      >
        {/* At most three actions after the title, and under the width of a
            common phone two, so that the name of the file stays readable. */}
        {switchView && !narrow && (
          <IconAction
            label={switchView.label}
            icon={switchView.icon}
            action={switchView.action}
            disabled={switchView.disabled}
          />
        )}
        <MoreOptions ref={more}>
          {switchView && narrow && <MoreAction {...switchView} />}
          <MoreAction
            label="Text size"
            icon={ALargeSmall}
            pressed={sizing}
            action={() => setSizing(!sizing)}
          />
          {draft && !discard && (
            <MoreAction
              label="Discard changes"
              icon={Undo2}
              disabled={busy}
              action={() => setDiscard(true)}
            />
          )}
        </MoreOptions>
        <Button
          className="h-12 min-w-16"
          disabled={
            readOnly ||
            !draft ||
            !disk.data ||
            !!conflict ||
            busy ||
            offline ||
            discard
          }
          onClick={() => void save()}
        >
          {/* Both labels take the same place, so the title keeps its width
              while the file saves. */}
          <span className="grid *:col-start-1 *:row-start-1">
            <span className={busy ? 'invisible' : undefined}>Save</span>
            <span className={busy ? undefined : 'invisible'}>Saving…</span>
          </span>
        </Button>
      </TopBar>
      {discard && (
        <div className="grid gap-2 border-b border-hairline p-4">
          <h2 className="font-semibold">Discard changes to {name}?</h2>
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              className="h-12"
              onClick={() => setDiscard(false)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              className="h-12"
              onClick={() => {
                book.update(file)
                setDiscard(false)
                setError(undefined)
                void disk.refetch()
              }}
            >
              Discard changes
            </Button>
          </div>
        </div>
      )}
      {readOnly && (
        <Note>
          Read only. Allow Change files in Settings → Engine on the PC to edit
          this file.
        </Note>
      )}
      {conflict && (
        <Note>
          The file changed on the PC. Copy your draft before discarding it to
          open the new version.
        </Note>
      )}
      {error != null && !conflict && <Failure error={error} />}
      {disk.error && (
        <Failure error={disk.error} retry={() => void disk.refetch()} />
      )}
      {!offline && disk.isPending && text === undefined && (
        <Note>Opening file…</Note>
      )}
      {text !== undefined && version !== undefined && (
        <Source
          hidden={preview}
          name={name}
          text={text}
          version={version}
          readOnly={readOnly}
          change={change}
          reveal={reveal}
          font={textZoom.editor}
          zoom={textZoom.zoom}
        />
      )}
      {preview && text !== undefined && (
        <MarkdownFile
          text={text}
          openPath={openPath}
          confirmLink={confirmLink}
          scale={textZoom.scale}
          zoom={textZoom.zoom}
        />
      )}
      {sizing && (
        <ZoomBar
          fontSize={textZoom.fontSize}
          zoom={textZoom.zoom}
          opener={more}
        />
      )}
    </div>
  )
}
