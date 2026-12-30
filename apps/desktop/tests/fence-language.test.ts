import { expect, it } from 'vitest'
import { fenceLanguage } from '@/shared/markdown/markdown-preview/fence-language'

it.each([
  // By the extension of the files.
  ['py', 'Python'],
  ['rs', 'Rust'],
  ['kt', 'Kotlin'],
  ['ps1', 'PowerShell'],
  ['md', 'Markdown'],
  ['h', 'C'],
  ['hpp', 'C++'],
  ['PY', 'Python'],
  // By the name or an alias, before an extension.
  ['cs', 'C#'],
  ['csharp', 'C#'],
  ['js', 'JavaScript'],
  ['ts', 'TypeScript'],
  ['tsx', 'TSX'],
  ['python', 'Python'],
  ['Rust', 'Rust'],
  ['sh', 'Shell'],
  ['yml', 'YAML'],
])('a fence with the name %s is %s', (name, language) => {
  expect(fenceLanguage(name)?.name).toBe(language)
})

it.each(['', 'text', 'txt', 'plaintext', 'mermaid', 'no-such-language'])(
  'a fence with the name "%s" stays plain',
  (name) => {
    expect(fenceLanguage(name)).toBeUndefined()
  },
)
