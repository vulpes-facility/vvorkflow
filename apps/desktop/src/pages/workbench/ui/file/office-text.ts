import type { DocxTextRunInfo } from '@silurus/ooxml/docx'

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

/** A change of font or a soft wrap can split a word. The parser reports
 * literal spaces in the text and a source path for each paragraph or cell. */
export function wordPageText(runs: readonly Run[]) {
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
      const between = separator(previous, run)
      if (between) output.push(between)
    }
    output.push(text)
    previous = run
  }
  return output.join('')
}

function separator(a: Run, b: Run) {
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
  const skipped = b.sourceRunIndex - a.sourceRunIndex - 1
  if (skipped <= 0) return ''
  return skipped === 1 ? '\n' : '\n\n'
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
