// Sample workspaces for the stories and the screen capture. It never goes into `src/`.
import type {
  SettingsLayer,
  WelcomeWorkspace,
  WorkspaceTabs,
} from '../src/pages/workbench'
import type { TerminalSession } from '../src/shared/api'
import { terminals } from './terminals'

declare global {
  interface Window {
    /** The state of the tabs that each sample workspace kept, for the tests. */
    savedWorkspaces?: Record<string, WorkspaceTabs>
    /** A test sets a reason to refuse the next backups of the workspaces. */
    refuseWorkspaceSave?: string
    /** Each project that Remove from workspace took away, for the tests. */
    removedProjects?: string[]
    /** Each session of no workspace that the user showed, for the tests. */
    shownTerminals?: string[]
    /** Each session that the user ended, for the tests. */
    endedTerminals?: string[]
    /** The terminal profile of each sample layer, for the tests. */
    layerProfiles?: Record<string, string | null>
  }
}

const worktree = '~/code/vvorkflow.terminal-tabs'

/** The recent workspaces of a sample engine: a workspace file, and a project. */
export const recentWorkspaces: WelcomeWorkspace[] = [
  {
    id: '~/code/vvorkflow.vvorkflow-workspace',
    name: 'vvorkflow',
    detail: '~/code/vvorkflow.vvorkflow-workspace',
    file: true,
  },
  {
    id: '~/code/atlas-api',
    name: 'atlas-api',
    detail: '~/code/atlas-api',
    file: false,
  },
]

/** The tabs that the sample engine kept for each recent workspace. */
export function workspaceStates(): Record<string, WorkspaceTabs> {
  return {
    '~/code/vvorkflow.vvorkflow-workspace': {
      groups: [
        {
          tabs: [
            { kind: 'file', worktree, path: 'README.md' },
            { kind: 'terminal', sessionId: 'agent-explorer' },
          ],
          active: 0,
        },
      ],
    },
    '~/code/atlas-api': {
      groups: [{ tabs: [{ kind: 'file', worktree, path: 'scratch.md' }] }],
    },
  }
}

/** The terminal sessions of each sample workspace. */
export const workspaceTerminals: Record<string, TerminalSession[]> = {
  '~/code/vvorkflow.vvorkflow-workspace': terminals,
  '~/code/atlas-api': [],
}

/** A session of an engine of an earlier version, of no workspace. */
export const otherTerminals: TerminalSession[] = terminals.slice(0, 1)

/** Takes a project away from the workspace: the stories only record it. */
export function removeProject(repository: { project?: string; name: string }) {
  ;(window.removedProjects ??= []).push(repository.project ?? repository.name)
}

/** Ends a session: the stories only record it. */
export function endTerminal(sessionId: string) {
  ;(window.endedTerminals ??= []).push(sessionId)
}

/** Shows a session in the workspace: the stories only record it. */
export function showTerminal(session: TerminalSession) {
  ;(window.shownTerminals ??= []).push(session.id)
}

/**
 * The layers of the terminal profile of a sample workspace file with two
 * projects; the first project has a profile of its own.
 */
export function sampleLayers(
  update: (layers: SettingsLayer[]) => void,
): SettingsLayer[] {
  const profiles: Record<string, string | null> = {
    workspace: null,
    'project-vvorkflow': 'bash',
    'project-atlas-api': null,
  }
  const make = (): SettingsLayer[] =>
    [
      ['workspace', 'Workspace vvorkflow'],
      ['project-vvorkflow', 'Project vvorkflow'],
      ['project-atlas-api', 'Project atlas-api'],
    ].map(([id, label]) => ({
      id: id!,
      label: label!,
      terminalProfile: profiles[id!] ?? null,
      setTerminalProfile: async (profile: string | null) => {
        profiles[id!] = profile
        window.layerProfiles = { ...profiles }
        update(make())
      },
    }))
  return make()
}
