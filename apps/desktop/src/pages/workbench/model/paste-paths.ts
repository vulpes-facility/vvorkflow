import type { SessionShell } from '@/shared/api'
import { displayPath } from '@/shared/lib'

/**
 * The paste of dropped paths in a terminal (docs/architecture/terminals.md,
 * "Dropped paths"): each path in the quotes of the shell that the engine of
 * the session tells, or the reason that nothing is pasted.
 */
export type PastePlan =
  { kind: 'paste'; text: string } | { kind: 'refuse'; message: string }

const shells: readonly SessionShell[] = [
  'posix',
  'fish',
  'powershell',
  'cmd',
  'other',
]

/** The shell of a terminal from the words of its drop zone, if it is one. */
export function shellOf(words: string | undefined): SessionShell | undefined {
  return shells.find((shell) => shell === words)
}

export const earlierEngineMessage =
  'This terminal is on an earlier engine that does not tell its shell. Update the engine to paste paths.'

export const otherProgramMessage =
  'The program of this terminal is not a shell whose quotes vvorkflow knows, so no paths are pasted.'

export const controlCharacterMessage =
  'A path has a control character, so no paths are pasted.'

export const commandPromptMessage =
  'Command Prompt cannot take a path with %, ! or ", so no paths are pasted.'

export const notFullPathMessage =
  'A path is not a full path of the computer of this terminal, so no paths are pasted.'

/** A C0 control, DEL or a C1 control, such as a line break, a tab or Escape. */
function hasControl(path: string): boolean {
  return [...path].some((character) => {
    const code = character.codePointAt(0)!
    return code < 0x20 || (code >= 0x7f && code < 0xa0)
  })
}

const unixFull = /^\//
const windowsFull = /^(?:[a-z]:[\\/]|\\\\)/i

/** One full path in the quotes of `shell`, or the reason that it has none. */
function quote(
  path: string,
  shell: Exclude<SessionShell, 'other'>,
): { text: string } | { message: string } {
  const full = { unix: unixFull.test(path), windows: windowsFull.test(path) }
  switch (shell) {
    case 'posix':
      // Nothing is special in single quotes, also a backslash; a quote ends
      // them, and `\'` gives the quote.
      if (!full.unix) return { message: notFullPathMessage }
      return { text: `'${path.replaceAll("'", `'\\''`)}'` }
    case 'fish':
      // In single quotes, fish reads `\\` and `\'`.
      if (!full.unix) return { message: notFullPathMessage }
      return {
        text: `'${path.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`,
      }
    case 'powershell':
      // PowerShell reads each of the four curved single quotes as a quote too.
      if (!full.unix && !full.windows) return { message: notFullPathMessage }
      return {
        text: `'${path.replace(/['\u2018\u2019\u201a\u201b]/g, (mark) => mark + mark)}'`,
      }
    case 'cmd':
      // In double quotes, `%` and `!` still expand variables, and no quote
      // can be in a quoted word.
      if (!full.windows) return { message: notFullPathMessage }
      if (/[%!"]/.test(path)) return { message: commandPromptMessage }
      return { text: `"${path}"` }
  }
}

/**
 * The text that a drop of the full paths `paths` pastes in a terminal whose
 * engine tells `shell`: each path in quotes, with one space after each, and
 * never a line break. Nothing is pasted when one path cannot be: a path with
 * a control character, or a path that is not a full path of that shell.
 */
export function pastePaths(
  paths: readonly string[],
  shell: SessionShell | undefined,
): PastePlan {
  if (shell === undefined)
    return { kind: 'refuse', message: earlierEngineMessage }
  if (shell === 'other') return { kind: 'refuse', message: otherProgramMessage }
  const shown = paths.map(displayPath)
  if (shown.some(hasControl))
    return { kind: 'refuse', message: controlCharacterMessage }
  const quoted: string[] = []
  for (const path of shown) {
    const result = quote(path, shell)
    if ('message' in result) return { kind: 'refuse', ...result }
    quoted.push(result.text)
  }
  return { kind: 'paste', text: `${quoted.join(' ')} ` }
}
