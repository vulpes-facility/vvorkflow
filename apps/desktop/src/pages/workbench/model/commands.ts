import type { Platform } from '@/shared/lib'
import type { ExplorerSource } from './explorer'
/** A command of the window, as the command palette lists it. */
export interface Command {
  id: string
  /** The name, as the menus and the buttons of the window show it. */
  name: string
  /** The shortcut, such as `mod+shift+t`. */
  shortcut?: string
  run: () => void
}

const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

/**
 * The commands whose names have, for each word of `text`, a word that
 * starts with it, in their order. An empty text keeps each command.
 */
export function matchCommands<T extends Pick<Command, 'name'>>(
  commands: readonly T[],
  text: string,
): T[] {
  const wanted = wordsOf(text)
  return commands.filter((command) => {
    const words = wordsOf(command.name)
    return wanted.every((part) => words.some((word) => word.startsWith(part)))
  })
}

/** A choice of a list in the command palette, such as a language mode. */
export interface Choice {
  id: string
  name: string
  /** The other names of the choice, such as the extensions of a language. */
  aliases?: readonly string[]
  /** A fact after the name, such as the place of a workspace. */
  detail?: string
}

/**
 * The choices whose name or alias is `text`, and then the choices whose names
 * have each word of `text`, in their order. The letter case does not count.
 */
export function matchChoices<T extends Choice>(
  options: readonly T[],
  text: string,
): T[] {
  const query = text.trim().toLowerCase()
  const words = query.split(/\s+/)
  const exact: T[] = []
  const matches: T[] = []
  for (const option of options) {
    const name = option.name.toLowerCase()
    if (
      query &&
      [name, ...(option.aliases ?? [])].some(
        (alias) => alias.toLowerCase() === query,
      )
    )
      exact.push(option)
    else if (words.every((word) => name.includes(word))) matches.push(option)
  }
  return [...exact, ...matches]
}

/** Recheck availability when an input runs, including after a palette closes. */
export function dispatchCommand(
  entries: readonly { id: string; run?: () => void }[],
  id: string,
  blocked: boolean,
) {
  if (blocked) return false
  const command = entries.find((entry) => entry.id === id)
  if (!command?.run) return false
  command.run()
  return true
}

/** The files of Quick Open, which the palette lists and opens. */
export interface FilePicker {
  source: string
  worktrees: string[]
  list: NonNullable<ExplorerSource['searchFiles']>
  open: (worktree: string, path: string) => void
}

/** A list of choices in the command palette, such as the language modes. */
export interface Choices {
  label: string
  value: string
  options: Choice[]
  choose: (id: string) => void
}

/** What the command palette lists: the commands, the files, or choices. */
export type PaletteSource =
  | { commands: Command[]; platform: Platform }
  | { files: FilePicker }
  | { choices: Choices }
