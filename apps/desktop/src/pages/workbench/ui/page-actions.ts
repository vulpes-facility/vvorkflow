import { useMemo, type ContextType } from 'react'
import type { SettingsRequest } from '../model/settings'
import type { PluginNotices } from '../model/plugin-notices'
import type {
  AgentPort,
  PageActions,
  TerminalPort,
  WorkspacePort,
} from './ports'

/** What the actions of the Welcome and Settings tabs read from the page. */
export interface PageActionsInputs {
  workspaces: Pick<
    WorkspacePort,
    | 'openFolder'
    | 'openWorkspace'
    | 'createProject'
    | 'openProject'
    | 'openRecent'
  >
  terminals: Pick<TerminalPort, 'open' | 'openWith'>
  agents: Pick<AgentPort, 'list'>
  /** The window uses the engine of this computer. */
  local: boolean
  /** A remote engine can choose a folder to open. */
  remoteFolders: boolean
  /** The action of a command of the table, which runs it as its key does. */
  action: (id: string) => () => void
  settingsRequest?: SettingsRequest
  pluginNotices?: PluginNotices
  /** The engine of the window, its name, and whether the name is known. */
  engine: { id: string; name: string; known: boolean }
  /** The worktree where a new terminal starts. */
  viewed?: string
}

/**
 * The actions of the Welcome and Settings tabs, which have the same
 * availability as their commands, so that no button does nothing.
 */
export function pageActions({
  workspaces,
  terminals,
  agents,
  local,
  remoteFolders,
  action,
  settingsRequest,
  pluginNotices,
  engine,
  viewed,
}: PageActionsInputs): ContextType<typeof PageActions> {
  const { openWith } = terminals
  return {
    openFolder:
      remoteFolders || (local && workspaces.openFolder)
        ? action('open-folder')
        : undefined,
    openProject: workspaces.openProject,
    openWorkspace:
      local && workspaces.openWorkspace ? action('open-workspace') : undefined,
    openRecent: workspaces.openRecent,
    settingsRequest,
    pluginNotices,
    harnesses:
      agents.list && engine.known
        ? { engine: engine.id, name: engine.name, list: agents.list }
        : undefined,
    newProject: workspaces.createProject && action('new-project'),
    newTerminal: terminals.open && action('new-terminal'),
    // The Start of a harness in Settings opens in the viewed worktree, as
    // New terminal does.
    newTerminalWith:
      openWith && ((start, worktree) => openWith(start, worktree ?? viewed)),
  }
}

/**
 * The actions of the Welcome and Settings tabs, which keep their identity
 * while their inputs stay, so those tabs do not render again with the page.
 */
export function usePageActions({
  workspaces: {
    openFolder,
    openWorkspace,
    createProject,
    openProject,
    openRecent,
  },
  terminals: { open, openWith },
  agents: { list },
  local,
  remoteFolders,
  action,
  settingsRequest,
  pluginNotices,
  engine: { id, name, known },
  viewed,
}: PageActionsInputs) {
  return useMemo(
    () =>
      pageActions({
        workspaces: {
          openFolder,
          openWorkspace,
          createProject,
          openProject,
          openRecent,
        },
        terminals: { open, openWith },
        agents: { list },
        local,
        remoteFolders,
        action,
        settingsRequest,
        pluginNotices,
        engine: { id, name, known },
        viewed,
      }),
    [
      openFolder,
      openWorkspace,
      createProject,
      openProject,
      openRecent,
      open,
      openWith,
      list,
      local,
      remoteFolders,
      action,
      settingsRequest,
      pluginNotices,
      id,
      name,
      known,
      viewed,
    ],
  )
}
