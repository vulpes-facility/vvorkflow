import {
  openFolder,
  resumeWorkspace,
  type Repository,
  saveWorkspaceState,
  type Workspace,
} from '@/shared/api'
import { DraftBook } from '../model/drafts'
import type { Checkout, Connection, Opened } from '../model/ports'

// Capture ends on the PC stream before opening, including those during
// an individual read of a deferred project.
export async function openProjects(
  path: string,
  { sessions, link, recovery }: Connection,
): Promise<Opened> {
  const before = link.snapshot()
  const read = sessions.capture()
  const check = () => {
    if (
      !read.current() ||
      link.snapshot() !== before ||
      recovery.reconnecting() ||
      before.refused != null
    )
      throw new Error('The PC connection changed. Open the workspace again.')
  }
  try {
    check()
    const result = await resumeWorkspace({ kind: 'path', path })
    check()
    if (!result.opened) throw new Error('The PC did not return a workspace.')
    const { workspace, projects } = result.opened
    const entries = 'entries' in projects ? projects.entries : undefined
    const repositories = await Promise.all(
      workspace.projects.map((project, index) => {
        const entry = entries?.[index]
        if (!entry || 'deferred' in entry) return readProject(project)
        return 'value' in entry ? entry.value : undefined
      }),
    )
    check()
    const opened = assemble(
      workspace,
      new DraftBook(workspace.key, workspace.state, saveWorkspaceState),
      repositories,
    )
    // A read-only phone has no terminal list. A transient error does not
    // block Files. The terminal view reads the list again when it opens.
    const live =
      before.welcome.permissions?.includes('terminal') &&
      'value' in result.sessions
        ? result.sessions.value.filter(
            (session) => session.workspace === workspace.key,
          )
        : []
    read.commit(live)
    return opened
  } finally {
    read.close()
  }
}

function readProject(path: string) {
  return openFolder(path).catch(() => undefined)
}

/** A newer watched definition keeps the same draft book. */
export async function loadProjects(
  workspace: Workspace,
  drafts: DraftBook,
): Promise<Opened> {
  return assemble(
    workspace,
    drafts,
    await Promise.all(workspace.projects.map(readProject)),
  )
}

function assemble(
  workspace: Workspace,
  drafts: DraftBook,
  repositories: (Repository | undefined)[],
): Opened {
  const trees: Checkout[] = []
  const unavailable: string[] = []
  for (const [i, repo] of repositories.entries()) {
    if (!repo) {
      unavailable.push(workspace.projects[i])
      continue
    }
    for (const tree of repo.worktrees) {
      if (!trees.some((t) => t.worktree === tree.path))
        trees.push({
          name: repo.name,
          worktree: tree.path,
          branch: tree.branch,
        })
    }
  }
  return {
    workspace,
    trees,
    drafts,
    unavailable,
  }
}
