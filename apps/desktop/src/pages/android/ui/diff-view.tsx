import { useQuery } from '@tanstack/react-query'
import { unifiedMergeView } from '@codemirror/merge'
import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, lineNumbers } from '@codemirror/view'
import { useEffect, useRef } from 'react'
import type { WorktreeWatch } from '@/shared/api'
import { editorTheme, unifiedDiffOptions } from '@/shared/editor'
import { readDiff } from '../api/git'
import type { FileRef } from '../model/drafts'
import { DIFF_LIMIT, oversizedDiff } from '../model/diff-size'
import { Failure, Note, TopBar } from './controls'

/**
 * The changes of a file since `HEAD`, read-only, in one column: the lines of
 * `HEAD` that the file no longer has, above the lines that replace them, as
 * the unified diff of the desktop shows them. Long lines scroll sideways.
 */
export function DiffView({
  file,
  watch,
  offline,
  back,
}: {
  file: FileRef
  watch: WorktreeWatch
  offline: boolean
  back: () => void
}) {
  const name = file.path.split('/').at(-1)!
  const diff = useQuery({
    queryKey: ['pc', 'files', file.worktree, 'diff', file.path],
    queryFn: () => readDiff(watch, file.worktree, file.path),
    enabled: !offline,
    // The two texts can be large: Back lets them go, as the editor does.
    gcTime: 0,
  })
  const oversized =
    diff.data && oversizedDiff(diff.data.original, diff.data.current)
  return (
    <>
      <TopBar title={name} detail={file.path} back={back} />
      {diff.error ? (
        <Failure error={diff.error} retry={() => void diff.refetch()} />
      ) : !diff.data ? (
        <Note>Reading the changes…</Note>
      ) : oversized ? (
        <Note>{tooLarge(oversized)}</Note>
      ) : (
        <UnifiedDiff name={name} {...diff.data} />
      )}
    </>
  )
}

function tooLarge({
  unit,
  count,
}: {
  unit: 'lines' | 'characters'
  count: number
}) {
  const number = (value: number) => value.toLocaleString('en')
  return `This diff has ${number(count)} ${unit}, more than the ${number(DIFF_LIMIT[unit])} that the phone shows. Open the file on the PC to see its changes.`
}

function UnifiedDiff({
  name,
  original,
  current,
}: {
  name: string
  original: string
  current: string
}) {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!host.current) return
    const syntax = new Compartment()
    const view = new EditorView({
      parent: host.current,
      doc: current,
      extensions: [
        editorTheme,
        lineNumbers(),
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        // The diff takes the focus, so a keyboard scrolls its long lines.
        EditorView.contentAttributes.of({
          'aria-label': 'Changes of ' + name,
          'aria-readonly': 'true',
          tabindex: '0',
        }),
        unifiedMergeView({ original, ...unifiedDiffOptions }),
        syntax.of([]),
      ],
    })
    let live = true
    void LanguageDescription.matchFilename(languages, name)
      ?.load()
      .then((language) => {
        if (live) view.dispatch({ effects: syntax.reconfigure(language) })
      })
      .catch(() => {})
    return () => {
      live = false
      view.destroy()
    }
  }, [name, original, current])
  return (
    <div
      ref={host}
      className="min-h-0 flex-1 overflow-hidden select-text [--vv-editor-font-size:var(--vv-text-lg)] [--vv-editor-line-height:var(--vv-leading-lg)]"
    />
  )
}
