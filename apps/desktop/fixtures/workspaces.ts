// Sample workspaces for the stories and the screen capture. It never goes into `src/`.
import {
  remoteFolderSource,
  switchToRow,
  type SettingsLayer,
  type WelcomeWorkspace,
  type WorkspaceGroup,
  type WorkspaceList,
  type WorkspaceTabs,
} from '../src/pages/workbench'
import type {
  EngineList,
  BrowseFolder,
  FolderListing,
  PickedFolder,
} from '../src/shared/api'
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
    /**
     * Each action of the Workspaces view: its name, engine and key, or the
     * name or the path of a new workspace or a folder.
     */
    workspaceActions?: [string, string | null, string][]
    /** A test makes the next Start of the local engine fail with this reason. */
    refuseEngineStart?: string
    /** A test gives the projects root of Build box no folders. */
    noEngineFolders?: boolean
    pickedFolders?: PickedFolder[]
    resumeFolderRead?: () => void
    refuseFolderOpen?: string
    /** The number of requests to read the workspace list again. */
    workspaceRefreshes?: number
    refuseWorkspaceSwitch?: string
    /**
     * Gives the local engine of the sample workspace list these workspaces,
     * in this order, as a new read of the list would.
     */
    reorderWorkspaces?: (keys: string[]) => void
    /**
     * Ends the refresh of a sample list that shows the last answers, as the
     * first answer after the view opens would.
     */
    endWorkspaceRefresh?: () => void
  }
}

/** The engines of the sample workspace list: one answers, one is offline and one refuses access. */
export const workspaceEngines: EngineList = {
  engines: [
    { id: 'build', name: 'Build box', address: '127.0.0.1:7878' },
    { id: 'lab', name: 'Lab server', address: '127.0.0.1:7879' },
    { id: 'archive', name: 'Archive', address: '127.0.0.1:7880' },
  ],
  current: null,
}

/**
 * The sample workspace list in a store. After `reset`,
 * `window.reorderWorkspaces` changes it as a new read of the list would: the
 * local workspaces of its keys, in their order, and the others leave the
 * list. With `remote`, the window is on Build box and the local engine does
 * not run, until Start, after which the list reads its workspaces. With
 * `refreshing`, each section shows the last answer of its engine until
 * `window.endWorkspaceRefresh`. `window.reorderWorkspaces` gives the local
 * engine the sample workspaces of its keys, also ones that an earlier order
 * left out, as a new answer does.
 */
export function workspaceListStore(remote = false, refreshing = false) {
  const sample = () => {
    const list = sampleWorkspaceList(remote)
    return refreshing
      ? {
          ...list,
          groups: list.groups.map((group) => ({ ...group, refreshing: true })),
        }
      : list
  }
  let list = sample()
  const listeners = new Set<() => void>()
  const changed = () => {
    for (const listener of listeners) listener()
  }
  const start = async () => {
    window.workspaceActions = [
      ...(window.workspaceActions ?? []),
      ['start', null, ''],
    ]
    const refused = window.refuseEngineStart
    if (refused) throw new Error(refused)
    const running = sampleWorkspaceList(false).groups[0]!
    list = {
      ...list,
      groups: list.groups.map((group) =>
        group.engine === null ? { ...running, current: false } : group,
      ),
    }
    changed()
  }
  return {
    get: () => list,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    reset: () => {
      list = { ...sample(), start }
      window.endWorkspaceRefresh = () => {
        list = {
          ...list,
          groups: list.groups.map((group) => ({ ...group, refreshing: false })),
        }
        changed()
      }
      window.reorderWorkspaces = (keys) => {
        list = {
          ...list,
          groups: list.groups.map((group) =>
            group.engine === null
              ? {
                  ...group,
                  entries: keys.flatMap((key) =>
                    sampleWorkspaceList().groups[0]!.entries.filter(
                      (entry) => entry.key === key,
                    ),
                  ),
                }
              : group,
          ),
        }
        changed()
      }
    },
  }
}

/** The remote engine of the folder picker stories. */
async function browseSample({
  path = '/srv/ci',
  child,
}: BrowseFolder): Promise<FolderListing> {
  const root = '/srv/ci'
  const requested = child ? path + '/' + child : path || root
  const current = requested === root + '/linked' ? '/home/build' : requested
  if (current === '/wait')
    await new Promise<void>((resolve) => {
      window.resumeFolderRead = resolve
    })
  if (current === '/offline') throw new Error('Connection lost.')
  if (current === '/denied' || (window.noEngineFolders && current !== root))
    throw Object.assign(new Error('Folder access denied.'), {
      code: 'permissionDenied',
    })
  const names =
    current === root && !window.noEngineFolders
      ? ['deploy', 'linked', 'runner']
      : current === root + '/runner'
        ? ['deploy', 'logs']
        : current === '/srv'
          ? ['ci']
          : []
  return {
    key: current === 'C:\\repo' ? '\\\\?\\C:\\repo' : current,
    path: current,
    parent:
      current === '/'
        ? undefined
        : current.slice(0, current.lastIndexOf('/')) || '/',
    folders: names.map((name) => ({
      name,
      path: current + '/' + name,
      link: name === 'linked',
    })),
    canOpen: current !== '/hidden',
    reason: current === '/hidden' ? 'The owner hid this workspace.' : undefined,
    sharesOnOpen:
      current !== '/hidden' &&
      current !== root &&
      !current.startsWith(root + '/'),
    folderVersion: current === '/hidden' ? undefined : 'version-' + current,
    truncated: current === '/many',
  }
}

/**
 * The local engine and three saved remote engines without windows.
 * One lists a workspace, one is offline and one refuses access. Each action goes to
 * `window.workspaceActions`. With `remote`, the window is on Build box, and
 * the local engine does not run.
 */
export function sampleWorkspaceList(remote = false): WorkspaceList {
  const local: WorkspaceGroup = {
    engine: null,
    current: true,
    entries: [
      {
        key: '~/code/vvorkflow.vvorkflow-workspace',
        name: 'vvorkflow',
        path: '~/code/vvorkflow.vvorkflow-workspace',
        file: true,
        terminals: 2,
        drafts: 0,
        window: 'this',
        sharing: 'shared',
      },
      {
        key: '~/code/atlas-api',
        name: 'atlas-api',
        path: '~/code/atlas-api',
        file: false,
        terminals: 1,
        drafts: 1,
        sharing: 'shared',
      },
      {
        key: '~/code/atlas-web',
        name: 'atlas-web',
        path: '~/code/atlas-web',
        file: false,
        terminals: 0,
        window: 'other',
        sharing: 'notShared',
      },
      {
        key: '~/code/notes',
        name: 'notes',
        path: '~/code/notes',
        file: false,
        terminals: 0,
        drafts: 0,
        sharing: 'hidden',
      },
    ],
  }
  const groups: WorkspaceGroup[] = [
    remote
      ? { engine: null, current: false, stopped: true, entries: [] }
      : local,
    {
      engine: 'build',
      current: remote,
      entries: [
        {
          key: '/srv/ci/runner',
          name: 'runner',
          path: '/srv/ci/runner',
          file: false,
          terminals: 3,
          window: remote ? 'this' : undefined,
        },
      ],
    },
    {
      engine: 'lab',
      current: false,
      entries: [],
      error: 'The engine does not answer.',
    },
    {
      engine: 'archive',
      current: false,
      entries: [],
      error: 'Workspace access is off for this device.',
      settings: true,
    },
  ]
  const record =
    (name: string) =>
    (group: WorkspaceGroup, entry: { key: string }): Promise<void> => {
      window.workspaceActions = [
        ...(window.workspaceActions ?? []),
        [name, group.engine, entry.key],
      ]
      if (name === 'switch' && window.refuseWorkspaceSwitch)
        return Promise.reject(new Error(window.refuseWorkspaceSwitch))
      return Promise.resolve()
    }
  return {
    groups,
    refresh: () => {
      window.workspaceRefreshes = (window.workspaceRefreshes ?? 0) + 1
    },
    // The steps of the app, with the sample groups as the fresh answers.
    switchTo: (group, entry, ready = () => Promise.resolve(true)) =>
      switchToRow(group, entry, {
        answer: (engine) =>
          Promise.resolve(groups.find((item) => item.engine === engine)),
        runSwitch: (_name, run) => run(() => true),
        ready,
        focus: record('switch'),
        open: (group, entry) => record('switch')(group, entry),
      }),
    openInWindow: record('window'),
    forget: record('forget'),
    hide: record('hide'),
    show: record('show'),
    share: record('share'),
    create: (group, name) => {
      window.workspaceActions = [
        ...(window.workspaceActions ?? []),
        ['create', group.engine, name],
      ]
      if (name === 'runner')
        return Promise.reject(
          new Error('runner is in the projects root already.'),
        )
      return Promise.resolve(
        group.engine === null ? `~/code/${name}` : `/srv/ci/${name}`,
      )
    },
    chooseFolder: () => Promise.resolve('~/code/picked'),
    folderSource: (_, current) =>
      remoteFolderSource(current ? '/srv/ci/runner' : undefined, browseSample),
    focusFolder: (group, path) =>
      record('focus')(group, { key: path }).then(
        () => path === '/srv/ci/runner',
      ),
    openFolder: async (group, path, picked) => {
      if (picked) {
        window.pickedFolders = [...(window.pickedFolders ?? []), picked]
        if (window.refuseFolderOpen) throw new Error(window.refuseFolderOpen)
      }
      await record('folder')(group, { key: path })
    },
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

/**
 * Tabs with titles that are longer than the widest tab: a file, its diff, two
 * reviews, a preview, a terminal and a browser page.
 */
export function longTabs(): WorkspaceTabs {
  const restoration =
    'apps/desktop/src/pages/workbench/ui/editor-area/workspace-tab-restoration.ts'
  const acknowledgments =
    'apps/desktop/src/shared/api/terminal-session-acknowledgments.ts'
  return {
    groups: [
      {
        tabs: [
          { kind: 'file', worktree, path: restoration },
          { kind: 'diff', worktree, path: restoration },
          {
            kind: 'review',
            worktree,
            path: acknowledgments,
            comparison: 'working',
          },
          {
            kind: 'review',
            worktree,
            path: 'apps/desktop/src/app/styles/tokens.css',
            comparison: `${'a41c9e2'.padEnd(40, '0')}..${'94331de'.padEnd(40, '0')}`,
          },
          {
            kind: 'preview',
            worktree,
            path: 'docs/architecture/workbench-tab-titles-and-tooltips.md',
          },
          { kind: 'terminal', sessionId: 'agent-long-title' },
          {
            kind: 'browser',
            browserId: 'b-long-host',
            url: 'https://storybook.preview.vvorkflow-desktop.internal.example.com/?path=/story/screens-workbench',
          },
        ],
        active: 0,
      },
    ],
  }
}

/**
 * More tabs than a row shows, in two groups. The last tab of each group is
 * its selected tab, so each row scrolls to it.
 */
export function manyTabs(): WorkspaceTabs {
  const files = [
    'README.md',
    'package.json',
    'apps/desktop/src/app/styles/tokens.css',
    'apps/desktop/src/app/styles/dockview-theme.css',
    'apps/desktop/src/pages/workbench/ui/editor-area/editor-tab.tsx',
    'apps/desktop/src/pages/workbench/ui/editor-area/focus-tab.ts',
    'apps/desktop/src/pages/workbench/ui/editor-area/tabs.ts',
    'apps/desktop/src/pages/workbench/ui/editor-area/panels.tsx',
    'apps/desktop/src/pages/workbench/ui/browser/browser-view.tsx',
    'apps/desktop/src/shared/ui/terminal-surface.tsx',
    'apps/desktop/src/shared/api/sessions.ts',
    'apps/desktop/src/shared/api/worktrees.ts',
    'docs/conventions/design.md',
    'docs/architecture/workbench.md',
  ]
  return {
    groups: [
      {
        tabs: files.map((path) => ({ kind: 'file', worktree, path })),
        active: files.length - 1,
      },
      {
        tabs: [
          { kind: 'terminal', sessionId: 'shell-terminal-tabs' },
          { kind: 'terminal', sessionId: 'agent-explorer' },
          { kind: 'file', worktree, path: 'scratch.md' },
        ],
        position: { reference: 0, direction: 'right', width: 0.35, height: 1 },
        active: 2,
      },
    ],
    activeGroup: 0,
  }
}

/**
 * A group with two pinned tabs at its start, a file and a terminal, and
 * three other files after them; the last file is active.
 */
export function pinnedTabs(): WorkspaceTabs {
  return {
    groups: [
      {
        tabs: [
          { kind: 'file', worktree, path: 'README.md', pinned: true },
          { kind: 'terminal', sessionId: 'shell-terminal-tabs', pinned: true },
          { kind: 'file', worktree, path: 'package.json' },
          {
            kind: 'file',
            worktree,
            path: 'apps/desktop/src/pages/workbench/editor-area.tsx',
          },
          { kind: 'file', worktree, path: 'scratch.md' },
        ],
        active: 4,
      },
    ],
  }
}

/**
 * One file in two groups side by side: the panes of `scratch.md`, each with
 * its own place in the text. The left group has another file too.
 */
export function splitFile(): WorkspaceTabs {
  const scratch = (anchor: number) =>
    ({
      kind: 'file',
      worktree,
      path: 'scratch.md',
      editor: { anchor, head: anchor, top: 0, left: 0 },
    }) as const
  return {
    groups: [
      {
        tabs: [{ kind: 'file', worktree, path: 'README.md' }, scratch(0)],
        active: 1,
      },
      {
        tabs: [scratch(12)],
        position: { reference: 0, direction: 'right', width: 0.5, height: 1 },
        active: 0,
      },
    ],
    activeGroup: 1,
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
  const editors: Record<string, SettingsLayer['editor']> = {}
  const make = (): SettingsLayer[] =>
    [
      ['workspace', 'Workspace vvorkflow'],
      ['project-vvorkflow', 'Project vvorkflow'],
      ['project-atlas-api', 'Project atlas-api'],
    ].map(([id, label]) => ({
      id: id!,
      label: label!,
      terminalProfile: profiles[id!] ?? null,
      editor: editors[id!],
      setEditor: async (
        patch: Parameters<NonNullable<SettingsLayer['setEditor']>>[0],
      ) => {
        editors[id!] = { ...editors[id!], ...patch }
        update(make())
      },
      setTerminalProfile: async (profile: string | null) => {
        profiles[id!] = profile
        window.layerProfiles = { ...profiles }
        update(make())
      },
    }))
  return make()
}
