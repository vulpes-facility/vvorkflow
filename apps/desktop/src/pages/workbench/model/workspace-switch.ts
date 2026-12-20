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
  /**
   * Watches the workspace file of `key`, as `WorkspaceWatch` does.
   *
   * @returns The end of the watch.
   */
  watch: (key: string) => () => void
  /** The window wrote its workspace: a read of it on its way is old. */
  changed: () => void
}

/**
 * The switches of the workspace of a window (`docs/architecture/workspaces.md`,
 * "Terminals of a workspace", rule 2): each request replaces the earlier
 * ones, and only the last one shows its workspace.
 *
 * The claims of the window go one at a time, in the order of the requests.
 * A switch claims its workspace first, with the workspaces that the window
 * shows, before any other step: a window that owns the workspace gets the
 * focus at once, and no other window takes either workspace while the switch
 * runs. A switch that a newer one replaced, or that fails, gives the claim
 * back to the workspaces that the window shows, unless a newer switch claimed
 * since. The window watches the workspace file of the workspace that it
 * shows, once for each key.
 */
export class WorkspaceSwitch {
  private readonly steps: SwitchSteps
  private generation = 0
  /** The key of the workspace that the window shows. */
  private selected?: string
  /** The keys of the workspaces that it continues. */
  private continued: string[] = []
  /** The claims, one at a time, in their order. */
  private claims: Promise<unknown> = Promise.resolve()
  /** The request whose claim the app core holds, until it shows or gives it back. */
  private claimedBy?: number
  /** The key whose workspace file the window watches. */
  private watched?: string
  private unwatch?: () => void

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
    if (!this.isCurrent(request)) return false
    const same = workspace.key === this.selected
    if (same) return this.open(workspace, continues, request, same, detached)
    let shown = false
    try {
      const claimed = await this.claim(request, workspace.key, [
        ...(this.selected ? [this.selected] : []),
        ...this.continued,
      ])
      shown =
        !!claimed &&
        (await this.open(workspace, continues, request, same, detached))
      return shown
    } finally {
      if (!shown) await this.giveBack(request)
    }
  }

  /** Stops the watch of the workspace file, when the window goes. */
  close(): void {
    this.unwatch?.()
    this.unwatch = undefined
    this.watched = undefined
  }

  private async open(
    workspace: Workspace,
    continues: boolean,
    request: number,
    same: boolean,
    detached: string[] | undefined,
  ): Promise<boolean> {
    const { steps } = this
    // The projects open first, so that the Explorer has them at once, and
    // so that the engine can list the folders of the file tabs.
    const repositories = await Promise.all(
      workspace.projects.map((project) => steps.open(project)),
    )
    if (!this.isCurrent(request)) return false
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
      const owned = await this.claim(request, workspace.key, wanted)
      if (!owned || !this.isCurrent(request)) return false
      from = owned
    }
    this.selected = workspace.key
    this.continued = from
    if (this.claimedBy === request) this.claimedBy = undefined
    steps.show({ workspace, state, keeps: continues || same, from, detached })
    this.follow(workspace)
    return true
  }

  /**
   * Claims `key` and `continues` for `request`, after the claims before it.
   *
   * @returns What the app core answers, or none when a newer request
   *   replaced this one.
   */
  private claim(request: number, key: string, continues: readonly string[]) {
    return this.inOrder(async () => {
      if (!this.isCurrent(request)) return undefined
      const owned = await this.steps.claim(key, continues)
      if (owned) this.claimedBy = request
      return owned
    })
  }

  /** Gives the claim of `request` back, unless a newer request claimed since. */
  private giveBack(request: number) {
    return this.inOrder(async () => {
      if (this.claimedBy !== request) return
      this.claimedBy = undefined
      await this.steps.claim(this.selected ?? null, this.continued)
    })
  }

  private inOrder<T>(claim: () => Promise<T>): Promise<T> {
    const next = this.claims.then(claim)
    this.claims = next.catch(() => {})
    return next
  }

  /**
   * Watches the workspace file of the workspace that the window shows, once
   * for each key; after a write of the window to the same workspace, a read
   * on its way is old. An earlier engine has no watch of the file.
   */
  private follow(workspace: Workspace) {
    const legacy = !!workspace.file && workspace.version === undefined
    const key = legacy ? undefined : workspace.key
    if (key === this.watched) {
      if (key !== undefined) this.steps.changed()
      return
    }
    this.close()
    this.watched = key
    if (key !== undefined) this.unwatch = this.steps.watch(key)
  }
}
