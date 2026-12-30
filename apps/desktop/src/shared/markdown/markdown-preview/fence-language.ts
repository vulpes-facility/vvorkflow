import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'

/**
 * The names of a fence that say "no language". CodeMirror has `text` as a
 * file extension of LaTeX, which a fence with this name never means.
 */
const plain = new Set(['text'])

/**
 * The language of a fenced code block, from the name after its fence: a name
 * or an alias of a language, such as `python` or `cs`, or else the extension
 * of its files, such as `py` or `rs`.
 */
export function fenceLanguage(name: string): LanguageDescription | undefined {
  const lower = name.toLowerCase()
  if (plain.has(lower)) return undefined
  return (
    LanguageDescription.matchLanguageName(languages, name, false) ??
    languages.find(({ extensions }) => extensions.includes(lower))
  )
}
