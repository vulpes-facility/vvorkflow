import { useQuery } from '@tanstack/react-query'
import { unifiedMergeView } from '@codemirror/merge'
import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { Compartment, EditorState, StateEffect } from '@codemirror/state'
import { EditorView, lineNumbers } from '@codemirror/view'
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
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
import { useFileTextZoom } from '../model/text-zoom'
import { Failure, Note, TextSizeAction, TopBar, ZoomBar } from './controls'
import { usePinchZoom } from './pinch-zoom'
import { textPlace } from './text-place'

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
  // The diff shows the text size of the editor (docs/architecture/android.md,
  // "Text size").
  const textZoom = useFileTextZoom()
  const [sizing, setSizing] = useState(false)
  const sizer = useRef<HTMLButtonElement>(null)
  return (
    <>
      <TopBar title={name} detail={file.path} back={back}>
        <TextSizeAction
          ref={sizer}
          shown={sizing}
          toggle={() => setSizing(!sizing)}
        />
      </TopBar>
      {diff.error ? (
        <Failure error={diff.error} retry={() => void diff.refetch()} />
      ) : !shown ? (
        <Note>Reading the changes…</Note>
      ) : 'unit' in shown ? (
        <Note>{tooLarge(shown)}</Note>
      ) : (
        <UnifiedDiff
          name={name}
          {...shown}
          font={textZoom.editor}
          zoom={textZoom.zoom}
        />
      )}
      {sizing && (
        <ZoomBar
          fontSize={textZoom.fontSize}
          zoom={textZoom.zoom}
          opener={sizer}
        />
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
  font,
  zoom,
}: {
  name: string
  state: EditorState
  syntax: Compartment
  font: CSSProperties
  zoom: (step: 1 | -1) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const shown = useRef<EditorView | undefined>(undefined)
  const [place] = useState(textPlace)
  usePinchZoom(host, zoom)
  useEffect(() => {
    if (!host.current) return
    const view = new EditorView({ parent: host.current, state })
    view.dispatch({ effects: StateEffect.appendConfig.of(place.extension) })
    shown.current = view
    let live = true
    void LanguageDescription.matchFilename(languages, name)
      ?.load()
      .then((language) => {
        if (live) view.dispatch({ effects: syntax.reconfigure(language) })
      })
      .catch(() => {})
    return () => {
      live = false
      shown.current = undefined
      view.destroy()
    }
  }, [name, state, syntax, place])
  // A new font size changes the height of each line.
  useEffect(() => {
    if (shown.current) place.refit(shown.current)
  }, [font, place])
  return (
    <div
      ref={host}
      style={font}
      className="min-h-0 flex-1 touch-pan-x touch-pan-y overflow-hidden select-text"
    />
  )
}
