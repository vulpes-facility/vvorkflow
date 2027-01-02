import type {
  DocxTextRunInfo,
  DocxStorySource,
  DocRevision,
  RevisionAnchorRange,
} from '@silurus/ooxml/docx'

type Run = Pick<
  DocxTextRunInfo,
  | 'source'
  | 'text'
  | 'paragraphId'
  | 'optionalHyphenGlyph'
  | 'inlineContent'
  | 'sourceRunIndex'
  | 'y'
>

type HiddenRuns = Map<string, Map<number, number>>

const sourceKey = (source: DocxStorySource) =>
  JSON.stringify([source.story, source.storyInstance, source.path])

/** Index only the half-open ranges missing from the final view. Neither
 * the deleted text nor a list of all indices belongs in the reader. */
export function hiddenWordRuns(
  revisions: readonly Pick<DocRevision, 'kind'>[],
  anchors: readonly RevisionAnchorRange[],
): HiddenRuns {
  const hidden: HiddenRuns = new Map()
  for (const { revisionIndex, source, startRunIndex, endRunIndex } of anchors) {
    const kind = revisions[revisionIndex]?.kind
    if (kind !== 'deletion' && kind !== 'moveFrom') continue
    if (endRunIndex <= startRunIndex) continue
    const key = sourceKey(source)
    let ranges = hidden.get(key)
    if (!ranges) {
      ranges = new Map()
      hidden.set(key, ranges)
    }
    ranges.set(
      startRunIndex,
      Math.max(endRunIndex, ranges.get(startRunIndex) ?? 0),
    )
  }
  return hidden
}

/** A change of font or a soft wrap can split a word. The parser reports
 * literal spaces in the text and a source path for each paragraph or cell. */
export function wordPageText(runs: readonly Run[], hidden?: HiddenRuns) {
  const output: string[] = []
  let previous: Run | undefined
  for (const run of runs) {
    const text = run.inlineContent === 'tab' ? '\t' : run.text
    if (run.optionalHyphenGlyph || !text) {
      // A discretionary hyphen or inline object occupies its own index.
      if (previous && sameParagraph(previous, run)) previous = run
      continue
    }
    if (previous) {
      const between = separator(previous, run, hidden)
      if (between) output.push(between)
    }
    output.push(text)
    previous = run
  }
  return output.join('')
}

function separator(a: Run, b: Run, hidden?: HiddenRuns) {
  if (!sameParagraph(a, b)) return '\n'
  // Word line breaks take a source index but have no drawing run. A soft
  // wrap keeps the same or the next index. A gap alone on a line is not
  // a break. Preserve at most one blank line for consecutive breaks.
  if (
    a.y === b.y ||
    a.sourceRunIndex === undefined ||
    b.sourceRunIndex === undefined
  )
    return ''
  let index = a.sourceRunIndex + 1
  if (index >= b.sourceRunIndex) return ''
  const ranges =
    a.source && hidden?.size ? hidden.get(sourceKey(a.source)) : undefined
  let breaks = ''
  while (index < b.sourceRunIndex && breaks.length < 2) {
    const end = ranges?.get(index)
    if (end !== undefined) index = end
    else {
      breaks += '\n'
      index++
    }
  }
  return breaks
}

function sameParagraph(a: Run, b: Run) {
  const first = a.source,
    second = b.source
  if (!first || !second)
    return (
      !first &&
      !second &&
      a.paragraphId !== undefined &&
      a.paragraphId === b.paragraphId
    )
  return (
    first.story === second.story &&
    first.storyInstance === second.storyInstance &&
    first.path.length === second.path.length &&
    first.path.every((n, i) => n === second.path[i])
  )
}
