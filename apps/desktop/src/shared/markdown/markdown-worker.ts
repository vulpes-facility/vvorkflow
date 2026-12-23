// The worker of `MarkdownParser`: it parses each text that the window sends,
// and sends back its document.
import { parseMarkdown } from './markdown-document'
import type { ParseAnswer, ParseRequest } from './markdown-parser'

self.onmessage = ({ data }: MessageEvent<ParseRequest>) => {
  const answer: ParseAnswer = {
    id: data.id,
    document: parseMarkdown(data.text, data.prefix),
  }
  self.postMessage(answer)
}
