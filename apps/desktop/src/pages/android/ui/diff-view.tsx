import { useQuery } from '@tanstack/react-query'
import { unifiedMergeView } from '@codemirror/merge'
import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, lineNumbers } from '@codemirror/view'
import { useEffect, useMemo, useRef } from 'react'
import type { WorktreeWatch } from '@/shared/api'
import { editorTheme, removedLines, unifiedDiffOptions } from '@/shared/editor'
import { readDiff } from '../api/git'
import type { FileRef } from '../model/drafts'
import {
  DIFF_LIMIT,
  overLimit,
  oversizedDiff,
  type DiffSize,
} from '../model/diff-size'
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
  const shown = useMemo(
    () => diff.data && diffEditor(name, diff.data),
    [name, diff.data],
  )
  return (
    <>
      <TopBar title={name} detail={file.path} back={back} />
      {diff.error ? (
        <Failure error={diff.error} retry={() => void diff.refetch()} />
      ) : !shown ? (
        <Note>Reading the changes…</Note>
      ) : 'unit' in shown ? (
        <Note>{tooLarge(shown)}</Note>
      ) : (
        <UnifiedDiff name={name} {...shown} />
      )}
    </>
  )
}

const units = {
  lines: 'lines',
  characters: 'characters',
  removedLines: 'removed lines',
}

function tooLarge({ unit, count }: DiffSize) {
  const number = (value: number) => value.toLocaleString('en')
  return `This diff has ${number(count)} ${units[unit]}, more than the ${number(DIFF_LIMIT[unit])} that the phone shows. Open the file on the PC to see its changes.`
}

/**
 * The state of the diff editor, or the measure that makes the diff too large
 * for the phone. The state has the chunks of the diff before a view draws
 * them.
 */
function diffEditor(
  name: string,
  { original, current }: { original: string; current: string },
) {
  const oversized = oversizedDiff(original, current)
  if (oversized) return oversized
  const syntax = new Compartment()
  const state = EditorState.create({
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
  return overLimit('removedLines', removedLines(state)) ?? { state, syntax }
}

function UnifiedDiff({
  name,
  state,
  syntax,
}: {
  name: string
  state: EditorState
  syntax: Compartment
}) {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!host.current) return
    const view = new EditorView({ parent: host.current, state })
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
  }, [name, state, syntax])
  return (
    <div
      ref={host}
      className="min-h-0 flex-1 overflow-hidden select-text [--vv-editor-font-size:var(--vv-text-lg)] [--vv-editor-line-height:var(--vv-leading-lg)]"
    />
  )
}
