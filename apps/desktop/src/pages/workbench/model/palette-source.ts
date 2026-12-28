import type { Platform } from '@/shared/lib'
import type { Command, FilePicker, PaletteSource } from './commands'
import { languageChoices, languageOf } from './languages'
import { commandName } from './shortcuts'
import {
  choiceId,
  workspaceChoices,
  type WorkspaceEntry,
  type WorkspaceGroup,
} from './workspace-list'

/** The list that a command asks the command palette to show. */
export type PaletteKind = 'commands' | 'files' | 'language' | 'workspaces'

/** What each list of the palette reads, with the action of a choice. */
export interface PaletteInputs {
  kind?: PaletteKind
  commands: Command[]
  platform: Platform
  /** Quick Open, when the engine lists the files of the worktrees. */
  files?: FilePicker
  /** Switch workspace, when the window has the list of the workspaces. */
  workspaces?: {
    groups: readonly WorkspaceGroup[]
    engineName: (engine: string | null) => string
    switchTo: (group: WorkspaceGroup, entry: WorkspaceEntry) => void
  }
  /** Change language mode, for the file of the active code editor. */
  language?: {
    path: string
    /** The language that the user chose for the tab, or none for automatic. */
    language?: string
    associations?: Record<string, string>
    choose: (language: string) => void
  }
}

/**
 * The source of the command palette for the list that `kind` names, or none
 * when the window has nothing for it. Quick Open opens only a file of an
 * open worktree, and Switch workspace starts at the workspace of this
 * window.
 */
export function paletteSource({
  kind,
  commands,
  platform,
  files,
  workspaces,
  language,
}: PaletteInputs): PaletteSource | undefined {
  switch (kind) {
    case 'commands':
      return { commands, platform }
    case 'files':
      return (
        files && {
          files: {
            ...files,
            open: (worktree, path) => {
              if (files.worktrees.includes(worktree)) files.open(worktree, path)
            },
          },
        }
      )
    case 'workspaces': {
      if (!workspaces) return undefined
      const choices = workspaceChoices(workspaces.groups, workspaces.engineName)
      const shown = choices.find(
        ({ group, entry }) => group.current && entry.window === 'this',
      )
      return {
        choices: {
          label: commandName('switch-workspace').replace('…', ''),
          value: shown ? choiceId(shown.group, shown.entry) : '',
          options: choices,
          choose: (id) => {
            const chosen = choices.find((choice) => choice.id === id)
            if (chosen) workspaces.switchTo(chosen.group, chosen.entry)
          },
        },
      }
    }
    case 'language':
      return (
        language && {
          choices: {
            label: 'Language mode',
            value: language.language ?? '',
            options: [
              {
                id: '',
                name:
                  'Automatic (' +
                  languageOf(language.path, language.associations) +
                  ')',
              },
              ...languageChoices,
            ],
            choose: language.choose,
          },
        }
      )
    default:
      return undefined
  }
}
