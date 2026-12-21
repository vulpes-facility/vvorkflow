import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, it } from 'vitest'
import { errorText } from '../src/shared/lib'

const src = join(import.meta.dirname, '../src')

it('reads the message of an error and of a refusal of the app core', () => {
  expect(errorText(new Error('The folder is gone.'))).toBe(
    'The folder is gone.',
  )
  // A command of the app core refuses with a plain object, such as the
  // error of `new_window`.
  const refusal = { code: 'failedPrecondition', message: 'The window closed.' }
  expect(errorText(refusal)).toBe('The window closed.')
  expect(errorText('Cannot read the file.')).toBe('Cannot read the file.')
  expect(errorText(undefined)).toBe('undefined')
})

/** The source files of the app. */
function files(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) return files(path)
    return /\.tsx?$/.test(entry.name) ? [path] : []
  })
}

// One rule gives the text of a thrown value, so that each notice reads a
// refusal of the app core as well as an error.
it('no file writes the text of an error itself', () => {
  const copies = files(src)
    .filter((file) =>
      /\binstanceof Error\b\s*\?/.test(readFileSync(file, 'utf8')),
    )
    .map((file) => relative(src, file).replaceAll('\\', '/'))
  expect(copies).toEqual([])
})
