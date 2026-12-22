import { startTransition, useEffect, useId, useState } from 'react'
import type { MarkdownDocument } from '../../model/markdown-document'
import { markdownParser } from '../../model/markdown-parser'

/**
 * The document of a Markdown text for one preview. The worker of the window
 * parses each change of the text, and the preview keeps its last document
 * until the next one comes, which renders in a transition, so that a key
 * never waits for a parse or a render. Undefined until the first document.
 * The ids of the document have a prefix of its own.
 */
export function useMarkdown(text: string): MarkdownDocument | undefined {
  // The id of a React instance has characters that a footnote id should not have.
  const prefix = `md-${useId().replace(/\W/g, '')}-`
  const [document, setDocument] = useState<MarkdownDocument>()
  useEffect(() => {
    let current = true
    void markdownParser.parse(text, prefix).then((next) => {
      if (current) startTransition(() => setDocument(next))
    })
    return () => {
      current = false
    }
  }, [text, prefix])
  return document
}
