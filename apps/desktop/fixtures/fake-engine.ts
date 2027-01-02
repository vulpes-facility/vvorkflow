// The engine of the tests runs in Node and in the stories, so it uses no
// module of `src/`, and spells out the shapes of the protocol it answers.

declare global {
  interface Window {
    /** The engine that the windows of a test share, which the test gives. */
    vvEngine?: (
      label: string,
      command: string,
      args: unknown,
    ) => Promise<FakeAnswer>
    /** The label of this window, which the test gives. */
    vvWindow?: string
  }
}

/** A terminal session, as `session.list` answers it. */
export interface FakeSession {
  id: string
  title: string
  folder: string
  columns: number
  rows: number
  workspace?: string
}

/** The projects root of the fake engine. */
export const fakeRoot = '/home/alex/projects'

/** A refusal of the engine or of the app core, as the client parses it. */
export interface FakeRefusal {
  code: string
  message: string
}

/** The answer of the fake engine to one call of the web UI. */
export type FakeAnswer = { value: unknown } | { refusal: FakeRefusal }

/** Each repository in this engine has a single checkout. */
interface ExplorerView {
  engine: string
  workspace: string
  repository: string
  rows: { path: string; hidden: boolean }[]
}

type ExplorerChange = Omit<ExplorerView, 'rows'> & {
  action:
    | { kind: 'sync'; paths: string[] }
    | { kind: 'visibility'; path: string; hidden: boolean }
}

interface WorkspaceFile {
  projects: string[]
  settings: Record<string, unknown>
  version: number
}

const name = (path: string) =>
  path.slice(path.lastIndexOf('/') + 1).replace(/\.vvorkflow-workspace$/, '')

/**
 * A small engine and app core for the real workbench of `src/`, which the
 * windows of a test share: the sessions, the workspace files and their
 * state, and the workspaces that each window owns, as
 * `src-tauri/src/workbenches.rs` keeps them for one engine.
 */
export class FakeEngine {
  sessions: FakeSession[] = []
  readonly states = new Map<string, unknown>()
  readonly files = new Map<string, WorkspaceFile>()
  private readonly explorerViews: ExplorerView[] = []
  /** The keys of the recent workspaces, the last one first. */
  recent: string[] = []
  /** The answer of `startup_folders` for each window. */
  readonly startup = new Map<string, string[] | null>()
  /** The keys that each window owns: its workspace first. */
  readonly owners = new Map<string, string[]>()
  /** The title of each window, as the system shows it. */
  readonly titles = new Map<string, string>()
  /** Each window that got the focus because it owns a workspace. */
  readonly focused: string[] = []
  savedReads = 0
  bootstraps = 0
  warm = false
  warmAgents = false
  homeReads = 0
  private readonly lastReport = {
    agent: 'claude',
    updatedAt: 10_000,
    stale: true,
    windows: [{ period: '5h', remainingBps: 0 }],
  }
  private inventory(installed: boolean) {
    return {
      programs: [{ command: 'claude', path: '/usr/bin/claude' }],
      files: [installed ? '~/.claude/CLAUDE.md' : '~/.codex/AGENTS.md'],
      plugins: [
        {
          command: 'claude',
          installed,
          version: installed ? '1.0.0' : null,
          reference: '1.0.0',
          bundled: installed,
          conflict: false,
          legacy: false,
        },
      ],
    }
  }
  remoteRows = ['/srv/ci/runner']
  switched?: Record<string, unknown>
  /** The paths that the next dialogs of the app pick, in order. */
  readonly picks: string[] = []
  /** The promise that the answer of each method waits for, when the test sets one. */
  readonly holds = new Map<string, Promise<void>>()
  /** The refusal of each method of the engine that the test sets. */
  readonly refusals = new Map<string, FakeRefusal>()
  /** The methods of the engine in the order of their answers. */
  readonly answered: string[] = []
  /** The number of sessions that `session.create` started. */
  created = 0
  /** The folders of the projects root. */
  readonly projects: string[]
  private next = 1

  constructor(projects: string[], recent: string[] = []) {
    this.projects = projects
    this.recent = recent
  }

  /** Answers one call of the window `label`. */
  async answer(
    label: string,
    command: string,
    args: Record<string, unknown> | undefined,
  ): Promise<FakeAnswer> {
    try {
      return { value: await this.call(label, command, args ?? {}) }
    } catch (thrown) {
      return {
        refusal:
          typeof thrown === 'object' && thrown && 'code' in thrown
            ? (thrown as FakeRefusal)
            : { code: 'internal', message: String(thrown) },
      }
    }
  }

  private repository(path: string) {
    return {
      git: false,
      name: name(path),
      worktrees: [{ path, current: true }],
    }
  }

  private workspace(path: string) {
    const file = this.files.get(path)
    return {
      key: path,
      name: name(path),
      projects: file?.projects ?? [path],
      settings: file?.settings ?? {},
      file: file ? path : null,
      version: file ? String(file.version) : undefined,
      state: this.states.get(path) ?? null,
    }
  }

  private visit(key: string) {
    this.recent = [key, ...this.recent.filter((other) => other !== key)]
  }

  private claim(label: string, key: string | null, continues: string[]) {
    if (key === null) {
      this.owners.delete(label)
      return []
    }
    const owner = (wanted: string) =>
      [...this.owners].find(
        ([other, keys]) => other !== label && keys.includes(wanted),
      )?.[0]
    const other = owner(key)
    if (other) {
      this.focused.push(other)
      return null
    }
    const kept = [...new Set(continues)].filter(
      (wanted) => wanted !== key && !owner(wanted),
    )
    this.owners.set(label, [key, ...kept])
    return kept
  }

  private async request(method: string, params: Record<string, unknown>) {
    const refusal = this.refusals.get(method)
    if (refusal) throw refusal
    switch (method) {
      case 'hello':
        return { protocol: 12, root: fakeRoot, engineVersion: '0.0.0' }
      case 'project.list':
        return this.projects.map((path) => ({
          path,
          name: name(path),
          git: false,
        }))
      case 'folder.open':
        return this.repository(String(params.path))
      case 'workspace.resume': {
        const target = params.target as
          { kind: 'last' } | { kind: 'path'; path: string }
        const key = target.kind === 'last' ? this.recent[0] : target.path
        const error = this.refusals.get('session.list')
        const sessions = error ? { error } : { value: [...this.sessions] }
        if (!key) return { opened: null, sessions }
        this.visit(key)
        const workspace = this.workspace(key)
        const entries = workspace.projects.map((path) => ({
          value: this.repository(path),
        }))
        return { opened: { workspace, projects: { entries } }, sessions }
      }
      case 'directory.list':
      case 'git.status':
        return []
      case 'agent.list':
        return this.warmAgents
          ? this.inventory(false).programs.map((p) => ({
              ...p,
              usage: this.lastReport,
            }))
          : []
      case 'agent.usage':
        return {
          ...this.lastReport,
          updatedAt: Math.floor(Date.now() / 1000),
          stale: false,
          windows: [{ period: '5h', remainingBps: 2500 }],
        }
      case 'worktree.watch':
      case 'worktree.unwatch':
      case 'session.detach':
      case 'session.resize':
      case 'session.write':
        return {}
      case 'workspace.recent':
        return this.recent.map((key) => ({
          key,
          name: name(key),
          file: this.files.has(key) ? key : null,
        }))
      case 'workspace.open': {
        const path = String(params.path)
        if (!params.watch) this.visit(path)
        return this.workspace(path)
      }
      case 'workspace.write': {
        const path = String(params.path)
        const version = (this.files.get(path)?.version ?? 0) + 1
        this.files.set(path, {
          projects: params.projects as string[],
          settings: (params.settings as Record<string, unknown>) ?? {},
          version,
        })
        this.visit(path)
        return this.workspace(path)
      }
      case 'workspace.saveState':
        this.states.set(String(params.key), params.state)
        return {}
      case 'session.profiles':
        return [
          { name: 'zsh', program: '/bin/zsh', arguments: [], default: true },
        ]
      case 'session.create': {
        const info: FakeSession = {
          id: `session-${this.next}`,
          title: `T${this.next++}`,
          folder: (params.worktree as string | undefined) ?? fakeRoot,
          columns: Number(params.columns),
          rows: Number(params.rows),
          workspace: params.workspace as string | undefined,
        }
        this.sessions.push(info)
        this.created++
        return info
      }
      case 'session.list':
        return this.sessions
      case 'session.attach': {
        const info = this.sessions.find(({ id }) => id === params.session)
        if (!info) throw { code: 'notFound', message: 'The session ended.' }
        return info
      }
      case 'session.kill':
        this.sessions = this.sessions.filter(({ id }) => id !== params.session)
        return {}
      default:
        throw {
          code: 'unavailable',
          message: `No ${method} in the fake engine.`,
        }
    }
  }

  private async call(
    label: string,
    command: string,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    switch (command) {
      case 'request': {
        const { method, params } = args.request as {
          method: string
          params: Record<string, unknown>
        }
        // The engine acts at once, and a hold makes only its answer late.
        const answer = this.request(method, params)
        // A refusal waits for the hold too, with no unhandled rejection.
        answer.catch(() => {})
        if (
          method === 'workspace.resume' &&
          (params.target as { kind: string }).kind === 'last'
        )
          await this.holds.get('resume.last')
        await this.holds.get(method)
        try {
          return await answer
        } finally {
          this.answered.push(method)
        }
      }
      case 'stream':
      case 'ack':
      case 'set_menus':
        return null
      case 'startup_folders':
        return this.startup.get(label) ?? null
      case 'claim_workspace':
        return this.claim(
          label,
          args.key as string | null,
          args.continues as string[],
        )
      case 'switch_workspace':
        this.switched = args
        return false
      case 'remember_layout':
        return null
      case 'agent_home':
        this.homeReads++
        await this.holds.get('agent_home')
        return this.warmAgents
          ? this.inventory(false)
          : { files: [], plugins: [] }
      case 'local_access':
        await this.holds.get('local_access')
        return {
          managed: true,
          peers: true,
          enabled: false,
          address: null,
          addresses: [],
          problem: null,
          devices: [],
        }
      case 'bootstrap': {
        this.bootstraps++
        return {
          settings: await this.call(label, 'read_settings', {}),
          engines: await this.call(label, 'list_engines', {}),
          status: 'ready',
          layout: this.warmAgents
            ? { view: 'agents', sideBarOpen: true }
            : this.warm
              ? { view: 'workspaces', sideBarOpen: true }
              : null,
          display: this.warmAgents
            ? {
                version: { epoch: 'existing', revision: 5 },
                usage: [this.lastReport],
                entries: [
                  {
                    kind: 'facts',
                    data: {
                      engineVersion: '1.0.0',
                      buildLabel: 'warm',
                      protocol: 22,
                    },
                  },
                  {
                    kind: 'profiles',
                    data: [{ name: 'cached shell', default: true }],
                  },
                  { kind: 'inventory', data: this.inventory(true) },
                  {
                    kind: 'access',
                    data: { enabled: true, managed: true, peers: true },
                  },
                ].map((value, index) => ({
                  engine: null,
                  revision: index + 1,
                  value,
                })),
              }
            : this.warm
              ? {
                  version: { epoch: 'existing', revision: 2 },
                  entries: [null, 'build'].map((engine, index) => ({
                    engine,
                    revision: index + 1,
                    value: {
                      kind: 'workspaces',
                      data: (engine ? ['/srv/ci/runner'] : this.recent).map(
                        (key) => ({
                          key,
                          name: name(key),
                          file: null,
                          drafts: null,
                          terminals: 0,
                        }),
                      ),
                    },
                  })),
                }
              : null,
          overlays: [],
        }
      }
      case 'list_workspaces':
        if (args.engine === 'build') {
          this.savedReads++
          await this.holds.get('list.build')
          return {
            engine: 'build',
            current: false,
            error: null,
            settings: false,
            workspaces: this.remoteRows.map((key) => ({
              key,
              name: name(key),
              file: null,
              drafts: 0,
              terminals: 0,
              window: null,
            })),
          }
        }
        await this.holds.get('list.local')
        return {
          engine: null,
          current: true,
          error: null,
          settings: false,
          workspaces: this.recent.map((key) => {
            const owned = [...this.owners].find(([, keys]) =>
              keys.includes(key),
            )
            // A workspace that the window only continues names no window.
            const owner =
              owned?.[0] === label && owned[1][0] !== key
                ? undefined
                : owned?.[0]
            return {
              key,
              name: name(key),
              file: this.files.has(key) ? key : null,
              drafts: null,
              terminals: this.sessions.filter(
                (session) => session.workspace === key,
              ).length,
              window: owner ? (owner === label ? 'this' : 'other') : null,
            }
          }),
        }
      case 'focus_workspace': {
        const owner = [...this.owners].find(
          ([other, keys]) => other !== label && keys.includes(String(args.key)),
        )?.[0]
        if (owner) this.focused.push(owner)
        return owner !== undefined
      }
      case 'plugin:window|set_title':
        this.titles.set(label, String(args.value))
        return null
      case 'write_settings': {
        const { explorerViews } = args.patch as {
          explorerViews?: ExplorerChange[]
        }
        if (!explorerViews)
          throw {
            code: 'unavailable',
            message: 'Unknown settings change in the fake app.',
          }
        for (const { action, engine, workspace, repository } of explorerViews) {
          const view = this.explorerViews.find(
            (v) =>
              v.engine === engine &&
              v.workspace === workspace &&
              v.repository === repository,
          )
          if (action.kind === 'sync') {
            if (!view)
              this.explorerViews.push({
                engine,
                workspace,
                repository,
                rows: action.paths.map((path) => ({ path, hidden: false })),
              })
          } else if (action.kind === 'visibility') {
            const row = view?.rows.find((item) => item.path === action.path)
            if (row) row.hidden = action.hidden
          }
        }
        return this.call(label, 'read_settings', {})
      }
      case 'read_settings':
        return {
          explorerViews: structuredClone(this.explorerViews),
          colorTheme: 'dark',
          terminalScreenReader: false,
          terminalProfile: null,
          externalTerminal: null,
        }
      case 'list_engines':
        return {
          engines: [
            { id: 'build', name: 'Build box', address: '127.0.0.1:7878' },
          ],
          current: null,
        }
      case 'external_terminals':
        return []
      case 'pick_folder':
      case 'plugin:dialog|open':
      case 'plugin:dialog|save':
        return this.picks.shift() ?? null
      default:
        throw { code: 'unavailable', message: `No ${command} in the fake app.` }
    }
  }
}
