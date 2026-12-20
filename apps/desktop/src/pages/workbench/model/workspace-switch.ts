import type { Repository, SessionInfo, Workspace } from '@/shared/api'
import { continuedKeys } from './terminal-owner'
import type { WorkspaceTabs } from './workspace-tabs'

/** A workspace that the window shows after a switch. */
export interface Shown {
  workspace: Workspace
  /** The saved tabs of a workspace that opens; none when it keeps the tabs. */
  state: WorkspaceTabs | undefined
  /**
   * Whether it keeps the tabs of the window: it continues the last
   * workspace, or it is the same one.
   */
  keeps: boolean
  /** The keys of the workspaces that it continues, which the window owns. */
  from: string[]
  /** The detached terminals that it keeps, or none for those of the window. */
  detached?: string[]
}

/** What a switch needs from the engine, the app core and the page. */
export interface SwitchSteps {
  /** Opens a project of the workspace, or gives none when it does not open. */
  open: (project: string) => Promise<Repository | undefined>
  /** The saved tabs whose files are still in the worktrees `roots`. */
  tabs: (
    state: unknown,
    roots: ReadonlySet<string>,
  ) => Promise<WorkspaceTabs | undefined>
  /** The sessions of the engine. */
  sessions: () => Promise<readonly SessionInfo[] | undefined>
  /** Writes the backup of the workspace that the window shows. */
  flush: () => Promise<boolean>
  /**
   * Gives the window the workspace `key`, or none, and the workspaces of
   * `continues` that no other window owns.
   *
   * @returns The keys of `continues` that the window owns now, or none when
   *   another window owns `key`: that window gets the focus.
   */
  claim: (
    key: string | null,
    continues: readonly string[],
  ) => Promise<string[] | undefined>
  /** Shows the workspace in the window. */
  show: (shown: Shown) => void
}

/**
 * The switches of the workspace of a window (`docs/architecture/workspaces.md`,
 * "Workspace windows"): each request replaces the earlier ones, and only the
 * last one shows its workspace.
 */
export class WorkspaceSwitch {
  private readonly steps: SwitchSteps
  private generation = 0
  /** The key of the workspace that the window shows. */
  private selected?: string
  /** The keys of the workspaces that it continues. */
  private continued: string[] = []

  constructor(steps: SwitchSteps) {
    this.steps = steps
  }

  /** Starts a request, which replaces the earlier ones. */
  next(): number {
    return ++this.generation
  }

  /** Whether no request came after `request`. */
  isCurrent(request: number): boolean {
    return request === this.generation
  }

  /**
   * Holds the workspace that the window shows now. The returned function
   * tells whether the window still shows it, with no request since.
   */
  hold = (): (() => boolean) => {
    const request = this.generation
    const key = this.selected
    return () => request === this.generation && key === this.selected
  }

  /**
   * Shows `workspace` for `request`: it takes the tabs of the window when it
   * `continues` the last workspace.
   *
   * @returns Whether the window shows it.
   */
  async show(
    workspace: Workspace,
    continues: boolean,
    request: number,
    detached?: string[],
  ): Promise<boolean> {
    const { steps } = this
    // The projects open first, so that the Explorer has them at once, and
    // so that the engine can list the folders of the file tabs.
    if (!this.isCurrent(request)) return false
    const repositories = await Promise.all(
      workspace.projects.map((project) => steps.open(project)),
    )
    if (!this.isCurrent(request)) return false
    const same = workspace.key === this.selected
    const roots = new Set(
      repositories.flatMap(
        (repository) => repository?.worktrees.map((tree) => tree.path) ?? [],
      ),
    )
    const [state, sessions] = await Promise.all([
      continues || same ? undefined : steps.tabs(workspace.state, roots),
      continues || same ? undefined : steps.sessions(),
    ])
    if (
      !this.isCurrent(request) ||
      !(await steps.flush()) ||
      !this.isCurrent(request)
    )
      return false
    // A workspace continues the last one when it takes its tabs, and the
    // workspaces of the sessions that its saved tabs name when it opens.
    let from = this.continued
    if (!same) {
      const wanted =
        continues && this.selected
          ? [...this.continued, this.selected]
          : continuedKeys(state, sessions ?? [], workspace.key)
      const owned = await steps.claim(workspace.key, wanted)
      if (!owned) return false
      if (!this.isCurrent(request)) {
        await steps.claim(this.selected ?? null, this.continued)
        return false
      }
      from = owned
    }
    this.selected = workspace.key
    this.continued = from
    steps.show({ workspace, state, keeps: continues || same, from, detached })
    return true
  }
}
