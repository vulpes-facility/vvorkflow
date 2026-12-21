import { useId, useMemo } from 'react'
import { parseMarkdown } from '../../model/markdown-document'

/**
 * The document of a Markdown text for one preview, parsed once for each
 * change of the text. The ids of the document have a prefix of its own.
 */
export function useMarkdown(text: string) {
  // The id of a React instance has characters that a footnote id should not have.
  const prefix = `md-${useId().replace(/\W/g, '')}-`
  return useMemo(() => parseMarkdown(text, prefix), [text, prefix])
}
