import { useEffect, useState, type ReactNode } from 'react'
import { LanguageDescription, HighlightStyle } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { highlightTree, tags } from '@lezer/highlight'
const colors = HighlightStyle.define([
  {
    tag: [tags.keyword, tags.modifier, tags.tagName],
    class: 'text-syntax-keyword',
  },
  { tag: [tags.string, tags.regexp], class: 'text-syntax-string' },
  { tag: [tags.number, tags.bool, tags.null], class: 'text-syntax-number' },
  { tag: tags.comment, class: 'text-syntax-comment italic' },
  {
    tag: [tags.function(tags.variableName), tags.attributeName],
    class: 'text-syntax-function',
  },
  { tag: [tags.typeName, tags.className], class: 'text-syntax-type' },
])

export function Fence({ language, text }: { language: string; text: string }) {
  const [highlight, setHighlight] = useState<{
    text: string
    language: string
    parts: ReactNode[]
  }>()
  useEffect(() => {
    const mode = LanguageDescription.matchLanguageName(
      languages,
      language,
      false,
    )
    if (!mode || text.length > 100_000) return
    let cancelled = false
    void mode
      .load()
      .then((support) => {
        if (cancelled) return
        const parts: ReactNode[] = []
        let end = 0
        highlightTree(
          support.language.parser.parse(text),
          colors,
          (from, to, classes) => {
            parts.push(
              text.slice(end, from),
              <span key={from} className={classes}>
                {text.slice(from, to)}
              </span>,
            )
            end = to
          },
        )
        parts.push(text.slice(end))
        setHighlight({ text, language, parts })
      })
      .catch(() => {}) // Unavailable grammars leave readable code.
    return () => {
      cancelled = true
    }
  }, [language, text])
  return highlight?.text === text && highlight.language === language
    ? highlight.parts
    : text
}
