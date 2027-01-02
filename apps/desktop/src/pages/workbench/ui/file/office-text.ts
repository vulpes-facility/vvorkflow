import type { DocxTextRunInfo } from '@silurus/ooxml/docx'

type Run = Pick<
  DocxTextRunInfo,
  'source' | 'text' | 'paragraphId' | 'optionalHyphenGlyph'
>

/** A change of font or a soft wrap can split a word. The parser reports
 * literal spaces in the text and a source path for each paragraph or cell. */
export function wordPageText(runs: readonly Run[]) {
  const output: string[] = []
  let previous: Run | undefined
  for (const run of runs) {
    if (run.optionalHyphenGlyph || !run.text) continue
    if (previous && !sameParagraph(previous, run)) output.push('\n')
    output.push(run.text)
    previous = run
  }
  return output.join('')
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
