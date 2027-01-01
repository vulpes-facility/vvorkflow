import type {
  Repository,
  ResumeTarget,
  SessionInfo,
  Workspace,
} from '@/shared/api'
import { SwitchProgress, type Switching } from './switch-progress'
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

/**
 * The live state of one visit. The switch can inspect it before it owns
 * the workspace, but only install it while it owns the final claim.
 */
export interface Visit {
  workspace?: Workspace
  current: () => boolean
  projects: () => Promise<(Repository | undefined)[]>
  sessions: () => readonly SessionInfo[] | undefined
  install: () => void
  close: () => void
  retrySessions?: () => Promise<readonly SessionInfo[] | undefined>
}

export type ResumePort = (
  target: ResumeTarget,
  current: () => boolean,
) => Promise<Visit | undefined>

export interface SessionProblem {
  error: unknown
  retry: () => void
}

/** What a switch needs from the engine, the app core and the page. */
export interface SwitchSteps {
  resume: ResumePort
  sessionProblem: (problem: SessionProblem | undefined) => void
  /** A late session list can add owners without replaying the saved tabs. */
  continued: (key: string, from: string[]) => void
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
  /** The window shows no workspace, because another window owns it. */
  leave: () => void
  /**
   * Shows the switch that runs, after `PROGRESS_DELAY`, or none when it
   * ends (`SwitchProgress`).
   */
  progress: (switching: Switching | undefined) => void
  /** Runs `run` after the next paint of the window. */
  afterPaint: (run: () => void) => void
}

/** The phases of a switch, in their order. */
const phases = [
  'start',
  'read',
  'claim',
  'open',
  'flush',
  'show',
  'render',
] as const

/** The name of the User Timing mark of a phase. */
const markName = (phase: (typeof phases)[number]) =>
  `workspace switch: ${phase}`

/**
 * The switches of the workspace of a window (`docs/architecture/workspaces.md`,
 * "Terminals of a workspace", rule 2): each request replaces the earlier
 * ones, and only the last one shows its workspace.
 *
 * Each claim of the window goes through one queue, in the order of the
 * requests. A switch claims its workspace first, with the workspaces that the
 * window shows, before any other step: a window that owns the workspace gets
 * the focus at once, and no other window takes either workspace while the
 * switch runs. The window lets go of a workspace only after it stops showing
 * it: the claim that drops it comes after the window shows the new one. A
 * switch that a newer one replaced, or that fails, gives the claim back to the
 * workspaces that the window shows, unless a newer switch claimed since. A
 * window shows only what it owns: when the app core refuses the workspace
 * that the window shows, the window shows none, and the owner has the focus.
 * The window watches the workspace file of the workspace that it shows, once
 * for each key. A request that switches to another workspace shows its
 * progress until it shows the workspace, fails or a newer request replaces
 * it.
 */
export class WorkspaceSwitch {
  private readonly steps: SwitchSteps
  private readonly progress: SwitchProgress
  /** The request of the switch that runs, and the end of its progress. */
  private switching?: { request: number; end: () => void }
  /**
   * The request of the last switch to another workspace, whose phases the
   * window marks until a newer request comes.
   */
  private timed?: number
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
    this.progress = new SwitchProgress(steps.progress)
  }

  /**
   * Starts a request, which replaces the earlier ones. A switch to another
   * workspace gives the `name` of that workspace, for its progress.
   */
  next(name?: string): number {
    const request = ++this.generation
    this.steps.sessionProblem(undefined)
    if (name === undefined) {
      this.switching = undefined
      this.timed = undefined
      this.progress.stop()
    } else {
      this.switching = { request, end: this.progress.start(name) }
      this.timed = request
      for (const phase of phases) performance.clearMarks(markName(phase))
      this.mark(request, 'start')
    }
    return request
  }

  /**
   * Marks the end of a phase of the switch of `request` for the performance
   * tools of the page (User Timing), only while it is the last switch to
   * another workspace and no request came after it
   * (`docs/architecture/workspaces.md`, "Workspace switches", rule 4).
   */
  private mark(request: number, phase: (typeof phases)[number]) {
    if (this.timed === request) performance.mark(markName(phase))
  }

  /** Ends the progress of the switch of `request`, such as at a failure. */
  end(request: number): void {
    if (this.switching?.request !== request) return
    this.switching.end()
    this.switching = undefined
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

  /** A path or the last accessible workspace, including an empty Welcome. */
  async resume(target: ResumeTarget, request: number): Promise<boolean> {
    const current = () => this.isCurrent(request)
    let visit: Visit | undefined
    try {
      visit = await this.steps.resume(target, current)
      if (!visit || !current() || !visit.current()) return false
      const { workspace, retrySessions } = visit
      if (!workspace) {
        visit.install()
        if (retrySessions) this.recoverSessions(retrySessions, request)
        return true
      }
      return await this.show(workspace, false, request, undefined, visit)
    } finally {
      visit?.close()
      this.end(request)
    }
  }

  /** The window went away, including any switch still waiting on the engine. */
  dispose(): void {
    this.next()
    this.close()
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
    visit?: Visit,
  ): Promise<boolean> {
    const current = () => this.isCurrent(request) && (!visit || visit.current())
    if (!current()) return false
    this.mark(request, 'read')
    const { key } = workspace
    const same = key === this.selected
    const shown = this.selected ? [this.selected, ...this.continued] : []
    let committed = false
    try {
      const first = await this.claim(request, key, shown)
      if (!first || !current()) return false
      this.mark(request, 'claim')
      const opened = await this.open(
        workspace,
        continues,
        request,
        same,
        current,
        visit,
      )
      if (!opened || !current()) return false
      // A workspace continues the last one when it takes its tabs, and the
      // workspaces of the sessions that its saved tabs name when it opens.
      let from = first
      let kept: readonly string[] = first
      if (!same) {
        const wanted =
          continues && this.selected
            ? [...this.continued, this.selected]
            : continuedKeys(opened.state, opened.sessions, key)
        // The window keeps what it shows until it shows the new workspace.
        const owned = await this.claim(request, key, [...wanted, ...shown])
        if (!owned || !current()) return false
        kept = owned
        // An end can overtake the final claim. Release its owner with the
        // outgoing keys instead of continuing a session that already ended.
        const live = visit?.sessions()
        const keep = live ? continuedKeys(opened.state, live, key) : wanted
        from = owned.filter((each) => keep.includes(each))
      }
      visit?.install()
      this.selected = key
      this.continued = from
      if (this.claimedBy === request) this.claimedBy = undefined
      committed = true
      this.mark(request, 'show')
      this.steps.show({
        workspace,
        state: opened.state,
        keeps: continues || same,
        from,
        detached,
      })
      if (this.timed === request)
        this.steps.afterPaint(() => this.mark(request, 'render'))
      this.end(request)
      this.follow(workspace)
      if (visit?.retrySessions)
        this.recoverSessions(visit.retrySessions, request, key, opened.state)
      // Then it lets go of the workspaces that it no longer shows.
      if (kept.length > from.length)
        await this.inOrder(() => this.take(key, from))
      return true
    } finally {
      if (!committed) {
        this.end(request)
        await this.giveBack(request)
      }
    }
  }

  /** Welcome and an opened workspace both retry only the missing list. */
  private recoverSessions(
    read: NonNullable<Visit['retrySessions']>,
    request: number,
    key?: string,
    state?: WorkspaceTabs,
  ) {
    const retry = () => {
      if (!this.isCurrent(request)) return
      this.steps.sessionProblem(undefined)
      void this.restoreSessions(read, request, key, state).catch(
        (error: unknown) => {
          if (this.isCurrent(request))
            this.steps.sessionProblem({ error, retry })
        },
      )
    }
    retry()
  }

  private async restoreSessions(
    read: NonNullable<Visit['retrySessions']>,
    request: number,
    key?: string,
    state?: WorkspaceTabs,
  ) {
    const sessions = await read()
    if (!sessions || key === undefined || !this.isCurrent(request)) return
    const wanted = continuedKeys(state, sessions, key)
    if (!wanted.length) return
    await this.inOrder(async () => {
      if (!this.isCurrent(request) || this.selected !== key) return
      const from = await this.take(key, [...this.continued, ...wanted])
      if (!from) return
      this.continued = from
      this.steps.continued(key, from)
    })
  }

  /** Stops the watch of the workspace file, when the window goes. */
  close(): void {
    this.unwatch?.()
    this.unwatch = undefined
    this.watched = undefined
  }

  /**
   * Opens the projects of `workspace`, reads its saved tabs and the sessions,
   * and writes the backup of the workspace that the window shows.
   *
   * @returns Its saved tabs and the sessions, or none when a newer request
   *   replaced this one or the backup failed.
   */
  private async open(
    workspace: Workspace,
    continues: boolean,
    request: number,
    same: boolean,
    current: () => boolean,
    visit?: Visit,
  ) {
    const { steps } = this
    // The projects open first, so that the Explorer has them at once, and
    // so that the engine can list the folders of the file tabs.
    const repositories = visit
      ? await visit.projects()
      : await Promise.all(
          workspace.projects.map((project) => steps.open(project)),
        )
    if (!current()) return undefined
    const roots = new Set(
      repositories.flatMap(
        (repository) => repository?.worktrees.map((tree) => tree.path) ?? [],
      ),
    )
    const [state, sessions] = await Promise.all([
      continues || same ? undefined : steps.tabs(workspace.state, roots),
      continues || same || visit ? undefined : steps.sessions(),
    ])
    if (
      !continues &&
      !same &&
      !workspace.file &&
      !workspace.projects.length &&
      workspace.state != null &&
      !state
    )
      throw new Error('The workspace backup could not be read.')
    if (!current()) return undefined
    this.mark(request, 'open')
    if (!(await steps.flush()) || !current()) return undefined
    this.mark(request, 'flush')
    return { state, sessions: visit?.sessions() ?? sessions ?? [] }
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
      const owned = await this.take(key, continues)
      if (owned) this.claimedBy = request
      return owned
    })
  }

  /** Gives the claim of `request` back, unless a newer request claimed since. */
  private giveBack(request: number) {
    return this.inOrder(async () => {
      if (this.claimedBy !== request) return
      this.claimedBy = undefined
      if (this.selected) await this.take(this.selected, this.continued)
      else await this.steps.claim(null, [])
    })
  }

  /**
   * Asks the app core for `key` and `continues`, in a turn of the queue. When
   * it refuses the workspace that the window shows, the window shows none
   * and owns none.
   */
  private async take(key: string, continues: readonly string[]) {
    const owned = await this.steps.claim(key, continues)
    if (!owned && key === this.selected) {
      this.selected = undefined
      this.continued = []
      this.claimedBy = undefined
      this.close()
      this.steps.leave()
      await this.steps.claim(null, [])
    }
    return owned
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
