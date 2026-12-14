/** A command of the window, as the command palette lists it. */
export interface Command {
  id: string
  /** The name, as the menus and the buttons of the window show it. */
  name: string
  /** The shortcut, such as `mod+shift+t`. */
  shortcut?: string
  run: () => void
}

/** The shortcut that opens the command palette; `F1` opens it too. */
export const COMMAND_PALETTE_SHORTCUT = 'mod+shift+p'

const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

/**
 * The commands whose names have, for each word of `text`, a word that
 * starts with it, in their order. An empty text keeps each command.
 */
export function matchCommands(commands: Command[], text: string): Command[] {
  const wanted = wordsOf(text)
  return commands.filter((command) => {
    const words = wordsOf(command.name)
    return wanted.every((part) => words.some((word) => word.startsWith(part)))
  })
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
