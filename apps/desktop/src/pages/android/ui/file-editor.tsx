import { useQuery, useQueryClient } from '@tanstack/react-query'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { LanguageDescription, indentUnit } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, keymap, lineNumbers } from '@codemirror/view'
import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
  type Ref,
} from 'react'
import {
  readFile,
  writeFile,
  type FileText,
  type WorktreeWatch,
} from '@/shared/api'
import {
  composedText,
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
import { Button } from '@/shared/ui'
import { sameFile, type DraftBook, type FileRef } from '../model/drafts'
import { Failure, Note, TopBar } from './controls'

/** What the page can ask of the editor of a file. */
interface SourceHandle {
  /**
   * The text of the editor for a save, after an open IME composition ends,
   * so that the save has the syllable, as on the desktop.
   */
  take(): Promise<string>
}

/**
 * A new text from the PC replaces a clean buffer only, by the rule of the
 * desktop editor (`docs/conventions/design.md`, "Editor", rule 8): an open
 * IME composition is an unsaved edit, so the content stays and becomes a
 * draft of the version it came from. Each edit names that version, so an
 * edit never takes a new version without its text.
 */
function Source({
  ref,
  name,
  text,
  version,
  readOnly,
  change,
}: {
  ref?: Ref<SourceHandle>
  name: string
  text: string
  /** The version of the file that `text` comes from. */
  version: string
  readOnly: boolean
  change: (text: string, base: string) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | undefined>(undefined)
  const displayed = useRef(text)
  // The version that the content of the editor comes from.
  const base = useRef(version)
  const [access] = useState(() => new Compartment())
  const edit = useEffectEvent(change)
  const initial = useEffectEvent(() => ({ text, version }))
  useImperativeHandle(ref, () => ({
    take: async () =>
      view.current ? composedText(view.current) : displayed.current,
  }))
  useEffect(() => {
    if (!host.current) return
    const { text: doc, version: from } = initial()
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
        access.of([]),
        lineNumbers(),
        EditorView.lineWrapping,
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
  }, [name, access])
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
  return (
    <div
      ref={host}
      className="min-h-0 flex-1 overflow-hidden select-text [--vv-editor-font-size:var(--vv-text-lg)] [--vv-editor-line-height:var(--vv-leading-lg)]"
    />
  )
}

export function FileEditor({
  file,
  book,
  readOnly,
  watch,
  back,
  busy,
  lock,
  offline,
}: {
  file: FileRef
  book: DraftBook
  readOnly: boolean
  watch: WorktreeWatch
  back: () => void
  busy: boolean
  lock: (value: boolean) => void
  offline: boolean
}) {
  const { worktree, path } = file
  const name = path.split('/').at(-1) ?? path
  const cache = useQueryClient()
  const key = ['pc', 'files', worktree, 'text', path]
  const disk = useQuery({
    queryKey: key,
    enabled: !offline,
    gcTime: 0,
    queryFn: async () => {
      await watch.watch(worktree)
      return readFile(worktree, path)
    },
  })
  const drafts = useSyncExternalStore(book.subscribe, book.snapshot)
  const draft = drafts.find((d) => sameFile(file, d))
  const [error, setError] = useState<unknown>()
  const [discard, setDiscard] = useState(false)
  const source = useRef<SourceHandle>(null)
  const conflict = draft && disk.data && draft.version !== disk.data.version
  const text = draft?.text ?? disk.data?.text
  const version = draft?.version ?? disk.data?.version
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
    const { version } = draft
    // The text of the editor, with the syllable of an open composition.
    await (source.current?.take() ?? Promise.resolve(draft.text))
      .then(async (text) => {
        const written = await writeFile(worktree, path, text, version)
        const saved: FileText = { version: written, text }
        await cache.cancelQueries({ queryKey: key })
        cache.setQueryData(key, saved)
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
  return (
    <>
      <TopBar
        back={back}
        title={name}
        detail={draft ? 'Unsaved changes' : path}
      >
        {draft && !discard && (
          <Button
            variant="ghost"
            className="h-12"
            disabled={busy}
            onClick={() => setDiscard(true)}
          >
            Discard
          </Button>
        )}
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
          {busy ? 'Saving…' : 'Save'}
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
          ref={source}
          name={name}
          text={text}
          version={version}
          readOnly={readOnly}
          change={change}
        />
      )}
    </>
  )
}
