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

/** An identifier of TypeScript. */
const NAME = '[A-Za-z_$][\\w$]*'

/**
 * The index after the comment, string or template literal at `at`, or `at`
 * when none starts there.
 */
function skip(code: string, at: number): number {
  const quote = code[at]
  if (quote === '/' && code[at + 1] === '/') {
    const end = code.indexOf('\n', at)
    return end < 0 ? code.length : end
  }
  if (quote === '/' && code[at + 1] === '*') {
    const end = code.indexOf('*/', at + 2)
    return end < 0 ? code.length : end + 2
  }
  if (quote !== '"' && quote !== "'" && quote !== '`') return at
  for (let i = at + 1; i < code.length; i++) {
    if (code[i] === '\\') i++
    else if (code[i] === quote) return i + 1
    else if (quote === '`' && code.startsWith('${', i))
      i = split(code, i + 2).end
  }
  return code.length
}

/**
 * The parts of the bracket that opens just before `from`, split at its own
 * commas, and the index of the bracket that closes it.
 */
function split(code: string, from: number): { parts: string[]; end: number } {
  const parts: string[] = []
  let depth = 0
  let start = from
  let i = from
  while (i < code.length) {
    const next = skip(code, i)
    if (next !== i) {
      i = next
      continue
    }
    const char = code[i]!
    if ('([{'.includes(char)) depth++
    else if (')]}'.includes(char)) {
      if (depth === 0) break
      depth--
    } else if (char === ',' && depth === 0) {
      parts.push(code.slice(start, i).trim())
      start = i + 1
    }
    i++
  }
  parts.push(code.slice(start, i).trim())
  return { parts, end: i }
}

/** The arguments of each call of the method `method` in `code`. */
function calls(code: string, method: string): string[][] {
  return [...code.matchAll(new RegExp(`\\.${method}\\s*\\(`, 'g'))].map(
    (call) => split(code, call.index + call[0].length).parts,
  )
}

/**
 * The name of the first parameter of `handler`: a function that it writes,
 * or a function, a method or a field of the file that it names.
 */
function firstParameter(code: string, handler: string): string | undefined {
  const parameter = (source: string) =>
    new RegExp(
      `^(?:async\\s*)?(?:function\\b[^(]*)?(?:\\(\\s*(${NAME})|(${NAME})\\s*=>)`,
    )
      .exec(source)
      ?.slice(1)
      .find(Boolean)
  const named = new RegExp(`^(?:this\\.)?(${NAME})$`).exec(handler)?.[1]
  if (!named) return parameter(handler)
  const name = named.replaceAll('$', '\\$')
  const definition = new RegExp(
    `(?:\\bfunction\\s+${name}\\s*|^\\s*(?:(?:private|protected|public|static|readonly|async)\\s+)*${name}\\s*(?=\\()|(?<![\\w$])${name}\\s*=(?![=>])\\s*)`,
    'm',
  ).exec(code)
  return definition
    ? parameter(code.slice(definition.index + definition[0].length))
    : undefined
}

/**
 * Whether a file writes the text of a caught or rejected value itself: with
 * its own test of Error, or with String or a template literal on a thrown
 * value, which turns a refusal of the app core into "[object Object]". A
 * thrown value is the parameter of a catch clause, of a catch handler, or of
 * the second handler of then, the reason of a rejected promise, or a value
 * with one of the names that this code gives it.
 */
function writesErrorText(code: string): boolean {
  if (/\binstanceof Error\b\s*\?/.test(code)) return true
  if (/\bString\(\s*[\w$.]+\.reason\s*\)/.test(code)) return true
  const names = new Set(['error', 'reason', 'thrown', 'cause'])
  for (const [, name] of code.matchAll(
    new RegExp(`(?<![.\\w$])catch\\s*\\(\\s*(${NAME})`, 'g'),
  ))
    names.add(name!)
  const handlers = [
    ...calls(code, 'catch').map((parts) => parts[0]),
    ...calls(code, 'then').map((parts) => parts[1]),
  ]
  for (const handler of handlers) {
    const name = handler && firstParameter(code, handler)
    if (name) names.add(name)
  }
  return [...names].some((name) => {
    const value = name.replaceAll('$', '\\$')
    return new RegExp(
      `\\bString\\(\\s*${value}\\s*\\)|\\$\\{\\s*${value}\\s*\\}`,
    ).test(code)
  })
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
