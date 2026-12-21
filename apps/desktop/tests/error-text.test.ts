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

/**
 * Whether a file writes the text of a caught or rejected value itself: with
 * its own test of Error, or with String on a thrown value, which turns a
 * refusal of the app core into "[object Object]". A thrown value is the
 * parameter of a catch clause or a catch handler, or has one of the names
 * that this code gives it.
 */
function writesErrorText(code: string): boolean {
  if (/\binstanceof Error\b\s*\?/.test(code)) return true
  const names = new Set(['error', 'reason', 'thrown', 'cause'])
  for (const [, name] of code.matchAll(/\bcatch\s*\(\s*\(?\s*(\w+)/g))
    names.add(name!)
  return [...names].some((name) =>
    new RegExp(`\\bString\\(${name}\\)`).test(code),
  )
}

it('finds the text of a value that a rejection handler writes itself', () => {
  const writes = [
    'void load().then((value) => show(value), (err) => notice(String(err)))',
    'load().then(show, function (problem) { notice(String(problem)) })',
    'function fail(why: unknown) { notice(String(why)) }\nload().then(show, fail)',
    'class A {\n  failed = (oops: unknown) => notice(String(oops))\n  run() { void load().catch(this.failed) }\n}',
    "for (const r of await Promise.allSettled(all)) if (r.status === 'rejected') notice(String(r.reason))",
    'load().catch((e) => notice(`Cannot load: ${e}`))',
    'try { load() } catch (oops) { notice(String(oops)) }',
  ]
  for (const code of writes) expect(writesErrorText(code), code).toBe(true)
  const reads = [
    'load().then((value) => notice(String(value)))',
    'load().then((count) => String(count), (err) => notice(errorText(err)))',
    'load().then(show, fail)\nfunction show(size: number) { notice(String(size)) }',
    'notice(`${files.length} files`)',
  ]
  for (const code of reads) expect(writesErrorText(code), code).toBe(false)
})

// One rule gives the text of a thrown value, so that each notice reads a
// refusal of the app core as well as an error.
it('no file writes the text of a caught or rejected value itself', () => {
  const copies = files(src)
    .filter((file) => writesErrorText(readFileSync(file, 'utf8')))
    .map((file) => relative(src, file).replaceAll('\\', '/'))
    // The one rule itself.
    .filter((file) => file !== 'shared/lib/error-text.ts')
  expect(copies).toEqual([])
})
