import { LanguageDescription } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { absoluteName } from '@/shared/lib'

export const plain = 'Plain Text'
export const modes = [
  plain,
  ...new Set(
    languages.map((mode) => mode.name).sort((a, b) => a.localeCompare(b)),
  ),
]
export const languageChoices = modes.map((name) => {
  const mode = languages.find((item) => item.name === name)
  return {
    id: name,
    name,
    aliases: mode && [
      ...mode.alias,
      ...mode.extensions.flatMap((ext) => [ext, '.' + ext]),
    ],
  }
})

export function languageOf(
  path: string,
  associations: Record<string, string> = {},
  override?: string,
) {
  const name = absoluteName(path)
  if (override && modes.includes(override)) return override
  const suffix = Object.keys(associations)
    .filter((ext) => name.toLowerCase().endsWith('.' + ext))
    .sort((a, b) => b.length - a.length)[0]
  const match = suffix && associations[suffix]
  if (match && modes.includes(match)) return match
  return (
    LanguageDescription.matchFilename(languages, name)?.name ??
    LanguageDescription.matchFilename(languages, name.toLowerCase())?.name ??
    plain
  )
}
