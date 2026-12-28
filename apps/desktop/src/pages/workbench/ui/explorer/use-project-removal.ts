import type { DockviewApi, IDockviewPanel } from 'dockview-react'
import { useState } from 'react'
import type { TerminalSession } from '@/shared/api'
import type { CloseGuard } from '../../model/close-guard'
import type { ExplorerRepository } from '../../model/explorer'
import type { NoticeSource } from '../../model/notices'
import { endTerminals } from '../../model/terminal-owner'
import type { WorkspaceJournal } from '../../model/workspace-journal'
import { terminalPanelId } from '../editor-area/tabs'
import type { TerminalPort, WorkspacePort } from '../ports'

/** What Remove from workspace changes besides the project. */
export interface ProjectRemovalPorts {
  /** The editor area, which reads and releases the tabs of the project. */
  dock: Pick<DockviewApi, 'panels' | 'getPanel'>
  guard: Pick<CloseGuard, 'release'>
  journal: Pick<
    WorkspaceJournal,
    'detached' | 'detach' | 'expanded' | 'expand' | 'flush'
  >
  removeProject?: WorkspacePort['removeProject']
  kill?: TerminalPort['kill']
}

/**
 * The tabs and the terminals of the worktrees of a project: the file tabs
 * that close with it, and the terminals that started in one of them.
 */
export function projectParts(
  repository: ExplorerRepository,
  panels: readonly IDockviewPanel[],
  terminals: readonly Pick<TerminalSession, 'id' | 'folder'>[],
) {
  const paths = new Set(repository.worktrees.map((tree) => tree.path))
  return {
    paths,
    files: panels.filter((panel) => paths.has(panel.params?.worktree)),
    terminals: terminals.filter(
      (session) => session.folder && paths.has(session.folder),
    ),
  }
}

/**
 * Takes a project away from the workspace, after the user confirmed the
 * edits of its tabs: the workspace detaches its terminals, which go on, and
 * forgets the expanded folders of its worktrees; its tabs close; and with
 * `end` its terminals end. Nothing changes when the engine refuses.
 */
export async function detachProject(
  repository: ExplorerRepository,
  parts: ReturnType<typeof projectParts>,
  choice: 'keep' | 'end' | undefined,
  { dock, guard, journal, removeProject, kill }: ProjectRemovalPorts,
) {
  const detached = new Set(journal.detached)
  for (const session of parts.terminals) detached.add(session.id)
  if ((await removeProject?.(repository, [...detached])) === false) return
  journal.detach(detached)
  if (journal.expanded)
    journal.expand(
      journal.expanded.filter(
        (id) => !parts.paths.has(id.split('\0')[1] ?? ''),
      ),
    )
  for (const panel of parts.files) guard.release(panel, 'project-removed')
  for (const session of parts.terminals)
    guard.release(dock.getPanel(terminalPanelId(session.id)), 'project-removed')
  await journal.flush()
  if (choice === 'end' && kill)
    await endTerminals(
      parts.terminals.map((session) => session.id),
      kill,
    )
}

/** What Remove from workspace reads from the page. */
export interface ProjectRemovalInputs extends Omit<
  ProjectRemovalPorts,
  'dock'
> {
  /** The editor area, none before it is ready. */
  dock: () => DockviewApi | undefined
  guard: Pick<CloseGuard, 'release' | 'confirmEdits'>
  terminals?: readonly TerminalSession[]
  reportError: (source: NoticeSource, reason: unknown) => void
}

/**
 * Remove from workspace of the Explorer (docs/architecture/workspaces.md):
 * a project with terminals asks first whether they go on or end. While
 * the removal runs, `removing` blocks the commands and the window.
 */
export function useProjectRemoval({
  dock: dockOf,
  terminals,
  reportError,
  ...ports
}: ProjectRemovalInputs) {
  const [asked, setAsked] = useState<ExplorerRepository>()
  const [removing, setRemoving] = useState(false)
  async function remove(
    repository: ExplorerRepository,
    choice?: 'keep' | 'end',
  ) {
    const dock = dockOf()
    if (!dock) return
    const parts = projectParts(repository, dock.panels, terminals ?? [])
    if (parts.terminals.length && !choice) {
      setAsked(repository)
      return
    }
    setAsked(undefined)
    const ids = new Set(parts.files.map((panel) => panel.id))
    if (!(await ports.guard.confirmEdits(ids))) return
    setRemoving(true)
    await detachProject(repository, parts, choice, { ...ports, dock })
      .catch((error: unknown) => reportError('Workspace', error))
      .finally(() => setRemoving(false))
  }
  return {
    /** The project whose terminals the question asks about. */
    asked,
    removing,
    remove,
    cancel: () => setAsked(undefined),
  }
}
