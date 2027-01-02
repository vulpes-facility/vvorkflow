import type { Meta, StoryObj } from '@storybook/react-vite'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { fn } from 'storybook/test'
import type { WorkspaceTabs } from '../../src/pages/workbench'
import { CloseDialog } from '../../src/pages/workbench/ui/editor-area/close-dialog'
import {
  SwitchProgress,
  type Switching,
} from '../../src/pages/workbench/model/switch-progress'
import { MacTrafficLights } from '../../fixtures/mac-traffic-lights'
import { sampleTransfers } from '../../fixtures/transfers'
import { explorerSettings } from '../../fixtures/explorer-layout'
import { moveBeside } from '../../src/pages/workbench/model/explorer-layout'
import {
  expandedPaths,
  largeExpandedPaths,
  largeRepositories,
  repositories,
} from '../../fixtures/repositories'
import { fileRepositories, sampleFiles } from '../../fixtures/files'
import {
  fileTypeExpandedPaths,
  fileTypeRepositories,
  fileTypeTabs,
} from '../../fixtures/file-types'
import {
  incomingDevices,
  sampleEngines,
  sampleEngineList,
} from '../../fixtures/engines'
import { sampleSharing } from '../../fixtures/access'
import { sampleAgentActions } from '../../fixtures/agent-actions'
import { sampleUsage } from '../../fixtures/agent-usage'
import { launchesOn, sampleLaunches } from '../../fixtures/agent-launches'
import { sampleAbout } from '../../fixtures/about'
import { noNotices, sampleNotices } from '../../fixtures/third-party-notices'
import { sampleMail, samplePager } from '../../fixtures/mail'
import { sampleGit } from '../../fixtures/git'
import { pagerSettings, sampleSettings } from '../../fixtures/settings'
import { sampleBrowser } from '../../fixtures/browser'
import { sampleUpdates } from '../../fixtures/updates'
import {
  defaultTerminalProfile,
  earlierTerminal,
  externalTerminals,
  findTerminal,
  linkTerminal,
  lateSizeTerminal,
  imageTerminals,
  launchedTerminal,
  windowsTerminal,
  longTitleTerminal,
  openInTerminal,
  startProfile,
  terminalProfiles,
  terminals,
  twentyTerminals,
} from '../../fixtures/terminals'
import {
  closeFile,
  closeFiles,
  closeTerminal,
  createProject,
  projects,
  refuseProject,
  status,
  fullScreenWindowControls,
  windowContext,
  windowControls,
} from '../../fixtures/workbench'
import {
  SampleWorkbench,
  type SampleWorkbenchProps,
} from '../../fixtures/sample-workbench'
import { sampleLooseFiles } from '../../fixtures/loose-files'
import {
  endTerminal,
  longTabs,
  manyTabs,
  otherTerminals,
  pinnedTabs,
  recentWorkspaces,
  splitFile,
  removeProject,
  sampleLayers,
  workspaceEngines,
  workspaceListStore,
  sampleWorkspaceList,
  showTerminal,
  workspaceStates,
  workspaceTerminals,
} from '../../fixtures/workspaces'

declare global {
  interface Window {
    externalEntries?: string[][]
    handlerRequests?: number
    /** The worktrees retained by the Search and Quick Open views in the test. */
    searchWatchPaths?: string[]
    /** The time that the open of a recent workspace takes, in ms. */
    openDelay?: number
  }
}

const meta = {
  title: 'Screens/Workbench',
  // The page, with the sample repositories served as the engine would.
  component: SampleWorkbench,
  decorators: [
    (Story, context) => (
      <div style={{ height: '100vh' }}>
        {context.args.platform === 'macos' &&
          context.args.windowControls &&
          context.args.windowControls !== fullScreenWindowControls && (
            <MacTrafficLights />
          )}
        <Story />
      </div>
    ),
  ],
  args: {
    platform: 'macos',
    windowControls,
    projects,
    context: windowContext,
    status,
    onCreateProject: createProject,
    onOpenFolder: fn(),
    onNewTerminal: fn(),
    terminalProfiles,
    defaultTerminalProfile,
    onNewTerminalWith: startProfile,
    externalTerminals,
    onOpenExternalTerminal: openInTerminal,
    externalEntryApps: () => {
      window.handlerRequests = (window.handlerRequests ?? 0) + 1
      return Promise.resolve([
        { name: 'Notes', app: 'file:///Applications/Notes.app/' },
        { name: 'TextEdit', app: 'file:///System/Applications/TextEdit.app/' },
      ])
    },
    onOpenExternalEntry: (target, action) => {
      // A loose file outside the worktrees comes with its token.
      const [worktree, path] =
        'token' in target ? ['', target.token] : [target.worktree, target.path]
      if (path.endsWith('/old-shell.tsx'))
        return Promise.reject(new Error('old-shell.tsx does not exist.'))
      window.externalEntries = [
        ...(window.externalEntries ?? []),
        [
          worktree,
          path,
          typeof action === 'string' ? action : action.openWithApp.app,
        ],
      ]
      return Promise.resolve()
    },
    onKillTerminal: endTerminal,
    onAddWorktree: fn(),
    onOpenProject: fn(),
    onOpenSettings: fn(),
  },
} satisfies Meta<typeof SampleWorkbench>

export default meta
type Story = StoryObj<typeof meta>

/** The main window on macOS, with the Welcome tab. */
export const MacosDark: Story = {}

/** The same window in the light theme. */
export const MacosLight: Story = { globals: { colorScheme: 'light' } }

/** In full screen, macOS hides the window buttons, and the logo and the title bar take their room. */
export const MacosFullScreen: Story = {
  args: { windowControls: fullScreenWindowControls },
}

/** The web UI on macOS has no native window buttons. */
export const MacosBrowser: Story = {
  args: { windowControls: undefined },
}

/** Windows has no native decorations: the title bar holds the caption buttons. */
export const WindowsDark: Story = {
  args: { platform: 'windows', windowControls },
}

/** Linux has no native decorations: the title bar holds round GNOME buttons. */
export const LinuxDark: Story = { args: { platform: 'linux', windowControls } }

/** The reference uses the window's keycaps and the gestures of terminal links. */
export const KeyboardShortcuts: Story = { ...WindowsDark }
export const KeyboardShortcutsLight: Story = { ...MacosLight }
export const KeyboardShortcutsGestures: Story = { ...MacosDark }
export const KeyboardShortcutsReflow320: Story = {
  ...LinuxDark,
  globals: { colorScheme: 'light' },
}

/** About vvorkflow, which the Help menu and the palette open on Windows. */
export const About: Story = {
  args: {
    platform: 'windows',
    windowControls,
    about: sampleAbout,
    notices: sampleNotices,
    engineVersion: '0.19.0-dev.10+123abcd',
    engineProtocol: 19,
  },
}
export const AboutLight: Story = {
  ...About,
  globals: { colorScheme: 'light' },
}
export const AboutReflow320: Story = { ...AboutLight }
/** Third-party licenses, which About opens over itself. */
export const ThirdPartyLicenses: Story = { ...About }
export const ThirdPartyLicensesLight: Story = { ...AboutLight }
export const ThirdPartyLicensesReflow320: Story = { ...AboutLight }
/** A development build has no notices, and says so. */
export const ThirdPartyLicensesDevBuild: Story = {
  args: { ...About.args, notices: noNotices },
}

function closeStory(request: typeof closeTerminal | typeof closeFile): Story {
  return {
    render: (args) => (
      <>
        <SampleWorkbench {...args} />
        <CloseDialog request={request} onDone={fn()} />
      </>
    ),
  }
}

/** Initial focus on Cancel must keep the start of each long question visible. */
export const CloseTerminal = closeStory(closeTerminal)
export const CloseTerminalLight: Story = {
  ...CloseTerminal,
  globals: { colorScheme: 'light' },
}
export const CloseTerminalReflow320: Story = { ...CloseTerminal }
export const CloseTerminalLightReflow320: Story = { ...CloseTerminalLight }
export const CloseFile = closeStory(closeFile)
export const CloseFileLight: Story = {
  ...CloseFile,
  globals: { colorScheme: 'light' },
}
export const CloseFileReflow320: Story = { ...CloseFile }
export const CloseFileLightReflow320: Story = { ...CloseFileLight }
export const CloseFiles = closeStory(closeFiles)
export const CloseFilesLight: Story = {
  ...CloseFiles,
  globals: { colorScheme: 'light' },
}
export const CloseFilesReflow320: Story = { ...CloseFiles }
export const CloseFilesLightReflow320: Story = { ...CloseFilesLight }

/** The first start: an empty projects root, and no status. */
export const FirstRun: Story = {
  args: { projects: [], context: undefined, status: undefined },
}

/** An engine that did not start, because its projects root is not correct. */
export const RootError: Story = {
  args: {
    projects: [],
    engineError: 'VVORKFLOW_ROOT is not an absolute path: projects.',
    context: undefined,
    status: undefined,
  },
}

/**
 * The same error with a long path at 320 CSS pixels wide (WCAG 2.2 SC
 * 1.4.10): the message wraps inside a long name, with no horizontal scroll.
 */
export const RootErrorReflow320: Story = {
  args: {
    ...RootError.args,
    engineError:
      'The projects root /home/someone/a-folder-name-that-has-no-place-to-break-in-it/vvorkflow is not a folder.',
  },
}

/**
 * The window with no handlers: no start actions and no settings, and the
 * command palette with the commands of the views only.
 */
export const AppStart: Story = {
  args: {
    projects: [],
    context: undefined,
    status: undefined,
    onCreateProject: undefined,
    onOpenFolder: undefined,
    onAddWorktree: undefined,
    onOpenProject: undefined,
    onOpenSettings: undefined,
  },
}

/**
 * The New project dialog, which the screen capture opens from the Welcome
 * tab, with a name in it.
 */
export const NewProject: Story = {}

/** The same dialog in the light theme. */
export const NewProjectLight: Story = { globals: { colorScheme: 'light' } }

/**
 * The dialog after the engine refused the name: the error is an icon next to
 * the name, with the message in its tooltip.
 */
export const NewProjectError: Story = {
  args: { onCreateProject: refuseProject },
}

/** The same error at 320 CSS pixels wide (WCAG 2.2 SC 1.4.10). */
export const NewProjectErrorReflow320: Story = {
  args: { onCreateProject: refuseProject },
}

/**
 * Engine settings, which the screen capture opens from the engine in
 * the status bar: the local engine in use, and one remote engine.
 */
export const Engines: Story = {
  render: function Render(args) {
    const [engines] = useState(() => args.engines ?? sampleEngines())
    const [settings] = useState(() => sampleSettings())
    return (
      <SampleWorkbench
        {...args}
        engines={engines}
        settings={settings}
        onOpenSettings={undefined}
      />
    )
  },
}

/** The same settings in the light theme. */
export const EnginesLight: Story = {
  render: Engines.render,
  globals: { colorScheme: 'light' },
}

/** A remote engine older than this desktop. The label is display only. */
export const EnginesUpdate: Story = {
  ...Engines,
  args: {
    engines: sampleEngines({ ...sampleEngineList, current: '1' }),
    engineRelease: '0.9.0',
    engineVersion: '0.9.0-dev.3+abc1234',
    about: sampleAbout,
  },
}
export const EnginesUpdateLight: Story = {
  ...EnginesUpdate,
  globals: { colorScheme: 'light' },
}
export const EnginesUpdateReflow320: Story = { ...EnginesUpdate }

/**
 * Engine settings with the row of the shared workspaces of the local engine,
 * whose dialog the screen tests open: shared, hidden and not shared ones,
 * each with the action that changes it.
 */
export const EnginesSharing: Story = {
  ...Engines,
  args: { engines: { ...sampleEngines(), sharing: sampleSharing() } },
}
export const EnginesSharingLight: Story = {
  ...EnginesSharing,
  globals: { colorScheme: 'light' },
}
export const EnginesSharingReflow320: Story = { ...EnginesSharing }

/**
 * A list of hidden workspaces that cannot be read: each workspace is
 * hidden, and the owner can reset the list.
 */
export const EnginesSharingProblem: Story = {
  ...Engines,
  args: {
    engines: {
      ...sampleEngines(),
      sharing: sampleSharing(
        'The list of the hidden workspaces cannot be read, so each workspace is hidden. Reset the list to show them again.',
      ),
    },
  },
}

/** The screen tests open each dialog from Engine settings. The engine to
 * remove has unsaved drafts in the local backups. */
const withDrafts = () =>
  sampleEngines(sampleEngineList, true, undefined, { 1: 2 })
export const EnginesRemove: Story = {
  ...Engines,
  args: { engines: withDrafts() },
}
export const EnginesRemoveLight: Story = {
  ...EnginesLight,
  args: { engines: withDrafts() },
}
export const EnginesRemoveReflow320: Story = {
  ...Engines,
  args: { engines: withDrafts() },
}

export const EnginesPermissions: Story = {
  ...Engines,
  args: { engines: incomingDevices() },
}
export const EnginesPermissionsLight: Story = {
  ...EnginesPermissions,
  globals: { colorScheme: 'light' },
}
export const EnginesPermissionsReflow320: Story = { ...EnginesPermissions }

export const EnginesAddress: Story = { ...Engines }
export const EnginesAddressLight: Story = { ...EnginesLight }
export const EnginesAddressReflow320: Story = { ...Engines }

/** A background connection that needs permission to read its credential. */
export const EnginesLocked: Story = {
  render: Engines.render,
  args: {
    engines: sampleEngines({
      ...sampleEngineList,
      unavailableCredentials: ['1'],
    }),
  },
}

/** The previous engine still owns the saved address. */
export const EnginesWaiting: Story = {
  render: Engines.render,
  args: { engines: sampleEngines(sampleEngineList, 'waiting') },
}

/** Start an outgoing pairing without switching the workbench. */
export const EnginesPair: Story = { render: Engines.render }

/** Verify the incoming code and default permissions in a narrow window. */
export const EnginesReceiveReflow320: Story = { render: Engines.render }

/** A refused local forward with its error next to the fields. */
export const EnginesError: Story = { render: Engines.render }

/** The same error at 320 CSS pixels wide (WCAG 2.2 SC 1.4.10). */
export const EnginesErrorReflow320: Story = { render: Engines.render }

/**
 * The window at 200 % zoom (WCAG 2.2 SC 1.4.4). The screen capture opens it
 * in a 720 by 450 viewport, which is a 1440 by 900 window at 200 %. The
 * editor area is then about as narrow as at the minimum window width with the
 * widest side bar.
 */
export const Zoomed200: Story = {}

/**
 * The window at 320 CSS pixels wide (WCAG 2.2 SC 1.4.10), as at 400 % zoom.
 * The side bar closes by itself, and the Welcome tab reflows to one column.
 */
export const Reflow320: Story = {}

/**
 * The Explorer with two repositories of three worktrees each. The current
 * worktree is open down to a deep folder, and it shows every git status.
 */
export const Explorer: Story = { args: { repositories, expandedPaths } }

/** A file ready to move. The screen check cuts it in the tree. */
export const ExplorerCut: Story = { ...Explorer }
/** The screen test selects a range of files without opening a preview. */
export const ExplorerSelection: Story = { ...Explorer }

export const OpenWithApps: Story = { ...Explorer }
export const OpenWithWindows: Story = {
  args: { ...Explorer.args, platform: 'windows', windowControls },
}
export const OpenWithUnavailable: Story = {
  args: {
    ...Explorer.args,
    platform: 'linux',
    windowControls,
    externalEntryApps: () => Promise.reject(new Error('No portal.')),
  },
}

/** A folder of 2,000 files, closed: the Explorer renders only the rows near its scroll area. */
export const LargeFolder: Story = {
  args: { repositories: largeRepositories, expandedPaths: largeExpandedPaths },
}

/** A linked checkout appears beside the selected tree on first open. */
export const LinkedWorktree: Story = {
  args: {
    settings: sampleSettings(),
    onOpenSettings: undefined,
    repositories: [
      {
        name: 'app',
        id: 'app',
        worktrees: [
          {
            id: 'app-main',
            path: '/code/app',
            branch: 'main',
            current: true,
            main: true,
            children: [{ id: 'readme', name: 'README.md', kind: 'file' }],
          },
          {
            id: 'app-review',
            path: '/outside/review',
            branch: 'review',
            current: false,
            children: [{ id: 'other', name: 'notes.txt', kind: 'file' }],
          },
        ],
      },
    ],
  },
  render: function Render(args) {
    // Even a watch that never answers cannot block a folder or search.
    const [files] = useState(() => {
      const sample = sampleFiles()
      sample.changes.watch = () => new Promise<void>(() => {})
      return sample
    })
    return <SampleWorkbench {...args} files={files} changes={files.changes} />
  },
}

/** The local presentation of two real project groups, including a hidden main checkout. */
function worktreeStory(hidden: boolean, writable = true): Story {
  const workspace = { key: '/code/team.vvorkflow-workspace', save: fn() }
  return {
    args: { workspace, onOpenSettings: undefined },
    render: function Render(args) {
      const [projects, setProjects] = useState(() =>
        fileRepositories.map((repo) => ({
          ...repo,
          project: repo.worktrees[0]!.path,
        })),
      )
      const [settings] = useState(() =>
        explorerSettings(workspace.key, projects, hidden),
      )
      const [files] = useState(() => {
        const sample = sampleFiles()
        sample.changes.retain = (paths, use) => {
          if (use === 'search') window.searchWatchPaths?.push(...paths)
          return () => {}
        }
        return sample
      })
      const [git] = useState(sampleGit)
      return (
        <SampleWorkbench
          {...args}
          repositories={projects}
          settings={settings}
          files={files}
          changes={files.changes}
          git={git}
          onMoveProject={
            writable
              ? async (move) => {
                  setProjects((current) =>
                    moveBeside(
                      current.map((repo) => repo.project),
                      move,
                    ).map((path) =>
                      current.find((repo) => repo.project === path)!,
                    ),
                  )
                }
              : undefined
          }
        />
      )
    },
  }
}

export const WorktreeOrder = worktreeStory(false)
export const WorktreeOrderLight: Story = { ...WorktreeOrder, ...MacosLight }
export const WorktreeReadOnly = worktreeStory(false, false)
export const WorktreesHidden = worktreeStory(true)
export const WorktreesHiddenLight: Story = { ...WorktreesHidden, ...MacosLight }
export const WorktreesRevealed: Story = {
  ...WorktreesHidden,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByTitle(/^Show hidden worktrees/))
  },
}
export const WorktreesRevealedLight: Story = {
  ...WorktreesRevealed,
  ...MacosLight,
}

/** The same tree on another computer, with its native transfer controls. */
export const RemoteExplorer: Story = {
  args: {
    repositories,
    expandedPaths,
    engineProtocol: 22,
    enginePermissions: ['files.read', 'files.write'],
    engines: sampleEngines({ ...sampleEngineList, current: '1' }),
    settings: sampleSettings(),
    onOpenSettings: undefined,
  },
  render: function Render(args) {
    const [transfers] = useState(sampleTransfers)
    return <SampleWorkbench {...args} transfers={transfers} />
  },
}

export const ReadOnlyExplorer: Story = {
  ...RemoteExplorer,
  args: { ...RemoteExplorer.args, enginePermissions: ['files.read'] },
}

/**
 * The Explorer with the sample text files: a file opens in a tab, where the
 * user edits and saves it. A story test changes a file through
 * `window.sampleFiles`, as another program does.
 */
export const Files: Story = {
  args: {
    repositories: fileRepositories,
    expandedPaths,
    onOpenSettings: undefined,
  },
  render: function Render(args) {
    const [files] = useState(() => {
      const created = sampleFiles()
      window.sampleFiles = created
      return created
    })
    const [settings] = useState(() => args.settings ?? sampleSettings())
    return (
      <SampleWorkbench
        {...args}
        settings={settings}
        files={files}
        changes={files.changes}
        onOpenLink={(url) => {
          window.openedLinks = [...(window.openedLinks ?? []), url]
        }}
      />
    )
  },
}

/**
 * Files that the user drags from the system over the editor area: the
 * highlight of the zone, with the action of the drop, covers the layout and
 * never moves it. The screen capture sends the drag (`window.dragFiles`).
 */
export const FileDrop: Story = { ...Files }

/** The same drag in the light theme. */
export const FileDropLight: Story = {
  ...Files,
  globals: { colorScheme: 'light' },
}

/** The drag over a folder of the Explorer, which copies into it. */
export const FileDropRow: Story = { ...Files }

/** The question before the copy of a drop into a folder of the Explorer. */
export const FileDropCopy: Story = { ...Files }

/**
 * The Search view with the matches of a query, which the screen capture
 * types, in the sample files.
 */
export const Search: Story = { ...Files }

/**
 * The sample files in a workspace that keeps no open folders yet: the
 * Explorer and the Search view keep their state in the workspace while
 * another view of the side bar shows.
 */
export const FilesInWorkspace: Story = {
  ...Files,
  args: {
    ...Files.args,
    expandedPaths: undefined,
    workspace: { key: '/code/vvorkflow', save: fn() },
  },
}

export const QuickOpen: Story = { ...Files }

/**
 * The sample files with each command of the window available, so that the
 * palette lists each command that Hotkeys lists.
 */
export const AllCommands: Story = {
  args: {
    ...Files.args,
    workspaceList: sampleWorkspaceList(),
    onOpenWorkspace: fn(),
    onAddProject: fn(),
  },
  render: function Render(args) {
    const [files] = useState(() => sampleFiles())
    const [settings] = useState(() => sampleSettings())
    const [engines] = useState(() => sampleEngines(sampleEngineList, false))
    const [browser] = useState(() => sampleBrowser())
    return (
      <SampleWorkbench
        {...args}
        settings={settings}
        files={files}
        changes={files.changes}
        engines={engines}
        browser={browser}
      />
    )
  },
}

function sampleStatusLine(
  custom = false,
  passthrough = "'/Applications/vvorkflow.app/Contents/MacOS/vvorkflow-server' usage claude --passthrough",
) {
  let managed = false
  return async (enabled?: boolean) => {
    if (enabled !== undefined) managed = enabled
    return {
      path: '~/.claude/settings.json',
      command:
        "'/Applications/vvorkflow.app/Contents/MacOS/vvorkflow-server' usage claude",
      passthrough,
      state: custom
        ? ('custom' as const)
        : managed
          ? ('managed' as const)
          : ('off' as const),
    }
  }
}

export const Agents: Story = {
  ...Files,
  args: {
    ...Files.args,
    repositories: fileRepositories.map((repo) => ({
      ...repo,
      worktrees: repo.worktrees.map((tree) =>
        tree.current
          ? {
              ...tree,
              children: [
                ...tree.children,
                { kind: 'file', id: 'agent-rules', name: 'AGENTS.md' },
                { kind: 'file', id: 'claude-rules', name: 'CLAUDE.md' },
                {
                  kind: 'folder',
                  id: 'claude',
                  name: '.claude',
                  children: [
                    {
                      kind: 'file',
                      id: 'claude-config',
                      name: 'settings.json',
                    },
                  ],
                },
              ],
            }
          : tree,
      ),
    })),
    workspace: { key: '/code/vvorkflow', save: fn() },
    agentHome: {
      pagerHooks: async () => 'approved',
      statusLine: sampleStatusLine(),
      checkInstall: async () => {},
      list: async () => ({
        files: ['~/.claude/CLAUDE.md', '~/.codex/AGENTS.md'],
        plugins: [
          {
            command: 'claude',
            installed: false,
            version: null,
            reference: '1.8.1',
            bundled: false,
            legacy: false,
            conflict: false,
          },
          {
            command: 'codex',
            installed: true,
            version: '1.2.1',
            reference: '1.8.1',
            bundled: false,
            legacy: false,
            conflict: false,
          },
          {
            command: 'agy',
            installed: true,
            version: '1.1.3',
            reference: '1.8.1',
            bundled: false,
            legacy: false,
            conflict: false,
          },
        ],
      }),
      read: async (label) => '# User instructions for ' + label,
    },
    agentUsage: sampleUsage(),
    agentLaunches: sampleLaunches(),
    listAgents: async () => [
      { command: 'claude', path: '/usr/local/bin/claude' },
      {
        command: 'codex',
        path: '/Users/dev/.local/bin/codex',
      },
      { command: 'agy', path: null },
    ],
  },
}

/** Old settings keep the arguments of Codex in words, for `cmd.exe`. */
export const AgentsOldWords: Story = {
  ...Agents,
  args: {
    ...Agents.args,
    platform: 'windows',
    defaultTerminalProfile: 'cmd',
    settings: sampleSettings({
      colorTheme: 'system',
      terminalScreenReader: false,
      terminalProfile: null,
      externalTerminal: null,
      agentCommands: {
        'local:codex': { program: '', args: ['--display', '50%'] },
      },
    }),
  },
}
export const AgentsLight: Story = {
  ...Agents,
  globals: { colorScheme: 'light' },
}
export const SettingsPlugins: Story = { ...Agents }
export const SettingsPluginsLight: Story = { ...AgentsLight }
export const SettingsPluginsReflow320: Story = { ...AgentsLight }
export const SettingsHarnesses: Story = { ...Agents }
export const SettingsHarnessesLight: Story = { ...AgentsLight }
export const SettingsHarnessesReflow320: Story = { ...AgentsLight }
/**
 * Agent launches on, with a Codex model that its program no longer lists.
 * The screen test approves Claude Code, which the engine refuses because
 * the arguments of Claude Code set the model.
 */
export const SettingsLaunches: Story = {
  ...Agents,
  args: { ...Agents.args, agentLaunches: sampleLaunches(launchesOn) },
}
/**
 * Agent launches on an engine list, where a test moves the window to another
 * engine while the launch settings show.
 */
export const SettingsLaunchesEngines: Story = {
  ...SettingsLaunches,
  args: { ...SettingsLaunches.args, engines: sampleEngines() },
}
export const SettingsLaunchesLight: Story = {
  ...SettingsLaunches,
  globals: { colorScheme: 'light' },
}
export const SettingsLaunchesReflow320: Story = { ...SettingsLaunchesLight }
export const AgentsUsage: Story = {
  ...Agents,
  args: {
    ...Agents.args,
    listAgents: async () => [
      { command: 'claude', path: '/usr/local/bin/claude' },
      { command: 'codex', path: '/Users/dev/.local/bin/codex' },
      { command: 'agy', path: '/Users/dev/.local/bin/agy' },
    ],
  },
}
/** The screen test opens the usage details of Codex. */
export const AgentsUsageDetails: Story = { ...AgentsUsage }
/** The screen test opens the usage details of Codex at 320 by 640 CSS pixels. */
export const AgentsReflow320: Story = {
  ...AgentsUsage,
  globals: { colorScheme: 'light' },
}
export const AgentsCustomLine: Story = {
  ...Agents,
  args: {
    ...Agents.args,
    agentHome: {
      ...Agents.args!.agentHome!,
      statusLine: sampleStatusLine(true),
    },
  },
}
/** The custom status line with the longest command, that of Windows. */
export const SettingsPluginsCustomLine: Story = {
  ...AgentsCustomLine,
  args: {
    ...AgentsCustomLine.args,
    agentHome: {
      ...AgentsCustomLine.args!.agentHome!,
      statusLine: sampleStatusLine(
        true,
        `powershell.exe -NoProfile -NonInteractive -Command "& 'C:/Users/dev/AppData/Local/vvorkflow/vvorkflow-server.exe' usage claude --passthrough"`,
      ),
    },
  },
}
export const SettingsPluginsCustomLineLight: Story = {
  ...SettingsPluginsCustomLine,
  globals: { colorScheme: 'light' },
}
export const SettingsPluginsCustomLineReflow320: Story = {
  ...SettingsPluginsCustomLineLight,
}
export const AgentsPlugins: Story = {
  ...AgentsUsage,
  args: {
    ...AgentsUsage.args,
    agentHome: {
      pagerHooks: async () => 'approved',
      statusLine: sampleStatusLine(),
      checkInstall: async () => {},
      list: async () => ({
        files: [],
        plugins: [
          {
            command: 'claude',
            installed: true,
            version: '1.1.0',
            reference: '1.8.1',
            bundled: false,
            legacy: true,
            conflict: false,
          },
          {
            command: 'codex',
            installed: !!window.terminalInput?.some(
              (line) => line === 'vv plugin install codex',
            ),
            version: null,
            reference: '1.8.1',
            bundled: false,
            legacy: false,
            conflict: false,
          },
          {
            command: 'agy',
            installed: false,
            version: null,
            reference: '1.8.1',
            bundled: false,
            legacy: false,
            conflict: false,
          },
        ],
      }),
      read: async () => '',
    },
  },
}
/** The Agents view of a remote engine, which has no user folders here. */
export const AgentsRemote: Story = {
  ...Agents,
  args: {
    ...Agents.args,
    engines: sampleEngines({ ...sampleEngineList, current: '1' }),
  },
}
export const AgentsPager: Story = {
  ...Agents,
  args: {
    ...Agents.args,
    mail: {
      ...sampleMail(),
      read: async () => ({
        machine: 'MacBook-Pro',
        runs: [],
        rooms: [],
      }),
    },
    agentHome: {
      ...Agents.args!.agentHome!,
      pagerHooks: async () =>
        document.documentElement.hasAttribute('data-approved')
          ? 'approved'
          : 'unapproved',
      list: async () => ({
        files: [],
        plugins: [
          {
            command: 'codex',
            installed: true,
            bundled: true,
            legacy: false,
            conflict: false,
            version: '1.8.1',
            reference: '1.8.1',
          },
          {
            command: 'claude',
            installed: false,
            bundled: false,
            legacy: false,
            conflict: false,
            version: null,
            reference: '1.8.1',
          },
        ],
      }),
    },
  },
}
/** Each window reads Pager and the Codex runs from its attributes, so that a test can change them. */
export const AgentsPagerRestart: Story = {
  ...AgentsPager,
  args: {
    ...AgentsPager.args,
    mail: {
      ...sampleMail(),
      read: async () => ({
        machine: 'MacBook-Pro',
        runs: (document.documentElement.dataset.runs ?? '')
          .split(' ')
          .filter(Boolean)
          .map((id) => ({
            id,
            agent: 'codex' as const,
            workspace: 'vvorkflow',
            remote: null,
          })),
        rooms: [],
      }),
      // Like the engine, report each change of the runs to every window.
      subscribe(changed) {
        window.addEventListener('example-runs', changed)
        return () => window.removeEventListener('example-runs', changed)
      },
    },
    agentHome: {
      ...AgentsPager.args!.agentHome!,
      pagerHooks: async () => 'approved',
      list: async () => ({
        files: [],
        plugins: [
          {
            command: 'codex',
            installed: true,
            bundled: true,
            legacy: false,
            conflict: false,
            version: document.documentElement.dataset.pager ?? '1.8.1',
            reference: '1.8.1',
          },
        ],
      }),
    },
  },
}
export const AgentsIncompatible: Story = {
  ...AgentsPlugins,
  args: {
    ...AgentsPlugins.args,
    agentHome: {
      ...AgentsPlugins.args!.agentHome!,
      checkInstall: async () => {
        throw new Error(
          'Pager 1.7.1 requires engine 0.15.0 or later. Update vvorkflow (current engine 0.14.0).',
        )
      },
    },
  },
}
/** Settings > Plugins before the engine answers the list of the plugins. */
export const AgentsPluginsLoading: Story = {
  ...AgentsPlugins,
  args: {
    ...AgentsPlugins.args,
    agentHome: {
      ...AgentsPlugins.args!.agentHome!,
      list: () => new Promise(() => {}),
    },
  },
}
export const Pager: Story = {
  ...Files,
  args: {
    ...Files.args,
    workspace: { key: '/code/vvorkflow', save: fn() },
    mail: sampleMail(),
    settings: pagerSettings(),
  },
}
export const PagerEngines: Story = {
  ...Pager,
  args: {
    ...Pager.args,
    engines: sampleEngines({ ...sampleEngineList, current: '1' }),
    pager: samplePager(),
  },
}
export const PagerLight: Story = {
  ...Pager,
  globals: { colorScheme: 'light' },
}
/** The screen test opens the details of a room. */
export const PagerRoom: Story = { ...Pager }
/** The screen test selects a room and filters its log by a member. */
export const PagerLog: Story = { ...Pager }
/** The screen test opens a ledger. */
export const PagerMessage: Story = { ...PagerLight }
/** A launch with a first prompt, which older entries do not have. */
export const PagerLaunch: Story = {
  ...Pager,
  args: {
    ...Pager.args,
    mail: sampleMail('Read the test report.\nList the failures.'),
  },
}
export const PagerLaunchReflow320: Story = {
  ...PagerLight,
  args: {
    ...Pager.args,
    mail: sampleMail('Review this identifier.\n'.padEnd(4096, 'a')),
  },
}
/** The screen test opens the details of a room at 320 by 640 CSS pixels. */
export const PagerReflow320: Story = { ...Pager }
/** The Pager before the engine answers the first snapshot. */
export const PagerLoading: Story = {
  ...Pager,
  args: {
    ...Pager.args,
    mail: { ...sampleMail(), read: () => new Promise(() => {}) },
  },
}
export const SourceControl: Story = {
  ...Files,
  args: { ...Files.args, git: sampleGit() },
}
/** The screen test opens the details of a commit. */
export const SourceControlCommit: Story = {
  ...SourceControl,
  globals: { colorScheme: 'light' },
}
/** The screen test opens the working diff of a file in a review tab. */
export const SourceControlReview: Story = { ...SourceControl }
/** The screen test selects the lines of a working diff to stage. */
export const SourceControlPartial: Story = { ...SourceControl }
/** The same selection in a narrow window. */
export const SourceControlPartialReflow320: Story = { ...SourceControl }
/** The screen test opens the history of a line from its note. */
export const LineHistory: Story = { ...SourceControl }
/** The screen test opens a PDF file of the Explorer in its reader. */
export const PdfReader: Story = { ...Files }
/** The same reader in a narrow window. */
export const PdfReaderReflow320: Story = { ...Files }
/** The screen test opens the Explorer as the drawer of a narrow window. */
export const DrawerReflow320: Story = { ...Files }

/** The same view in the light theme. */
export const SearchLight: Story = {
  ...Files,
  globals: { colorScheme: 'light' },
}

/**
 * The Settings tab, which the screen capture opens with the Settings button
 * of the activity bar.
 */
export const SettingsTab: Story = {
  args: { onOpenSettings: undefined },
  render: function Render(args) {
    const [settings] = useState(() => sampleSettings())
    const [engines] = useState(() => sampleEngines(sampleEngineList, false))
    return <SampleWorkbench {...args} settings={settings} engines={engines} />
  },
}

/**
 * The Settings tab of a workspace file with two projects: the terminal
 * profile has a control for the app, the workspace, and each project.
 */
export const SettingsEditor: Story = { ...SettingsTab }
export const SettingsTerminal: Story = { ...SettingsTab }

export const SettingsLayers: Story = {
  args: { onOpenSettings: undefined },
  render: function Render(args) {
    const [settings] = useState(() => sampleSettings())
    const [layers, setLayers] = useState(() =>
      sampleLayers((next) => setLayers(next)),
    )
    return (
      <SampleWorkbench {...args} settings={settings} settingsLayers={layers} />
    )
  },
}

/** Theme selection with a compact category picker. */
export const SettingsReflow320: Story = { ...SettingsTab }

/** The Hotkeys table with assigned and unassigned commands. */
export const SettingsHotkeys: Story = { ...SettingsTab }

/** Windows key names in the narrow Settings tab. */
export const SettingsHotkeysReflow320: Story = {
  ...SettingsTab,
  args: { ...SettingsTab.args, platform: 'windows' },
  globals: { colorScheme: 'light' },
}

/** The same tab in the light theme. */
export const SettingsTabLight: Story = {
  ...SettingsTab,
  globals: { colorScheme: 'light' },
}

/** A terminal with the screen reader mode of the settings on. */
export const TerminalScreenReader: Story = {
  args: { repositories, expandedPaths, terminals },
  render: function Render(args) {
    const [settings] = useState(() =>
      sampleSettings({
        colorTheme: 'system',
        terminalScreenReader: true,
        terminalProfile: null,
        externalTerminal: null,
      }),
    )
    return <SampleWorkbench {...args} settings={settings} />
  },
}

/** An update of the app, at the end of the status bar. */
export const UpdateReady: Story = {
  render: function Render(args) {
    const [updates] = useState(() => sampleUpdates())
    return <SampleWorkbench {...args} updates={updates} />
  },
}

/**
 * The browser panel: the command New browser tab opens a tab with an
 * address bar over the area of its page, which a story does not show.
 */
export const Browser: Story = {
  render: function Render(args) {
    const [browser] = useState(() => sampleBrowser())
    return <SampleWorkbench {...args} browser={browser} />
  },
}

/**
 * The command palette, which the screen capture opens with F1, with a text
 * that filters the commands.
 */
export const CommandPalette: Story = { args: { repositories, expandedPaths } }

/** The same palette in the light theme. */
export const CommandPaletteLight: Story = {
  args: { repositories, expandedPaths },
  globals: { colorScheme: 'light' },
}

/** The same Explorer in the light theme. */
export const ExplorerLight: Story = {
  args: { repositories, expandedPaths },
  globals: { colorScheme: 'light' },
}

/**
 * Two terminal tabs over the Explorer: the active tab runs a shell with the
 * ANSI colors and wide characters, as an agent's TUI would draw them.
 */
export const Terminal: Story = {
  args: {
    repositories,
    expandedPaths,
    terminals,
    onOpenLink: (url) => {
      window.openedLinks = [...(window.openedLinks ?? []), url]
    },
  },
}

/**
 * The active tab is a terminal that the engine of an earlier release still
 * runs after an update of the app: the engine in the status bar shows the
 * release of that engine.
 */
export const TerminalEarlierEngine: Story = {
  args: {
    repositories,
    expandedPaths,
    terminals: [...terminals, earlierTerminal],
    engineVersion: '0.20.0',
  },
  render: function Render(args) {
    const [engines] = useState(() => sampleEngines())
    const [settings] = useState(() => sampleSettings())
    return <SampleWorkbench {...args} engines={engines} settings={settings} />
  },
}

/** The same terminal in the light theme. */
export const TerminalEarlierEngineLight: Story = {
  ...TerminalEarlierEngine,
  globals: { colorScheme: 'light' },
}

/**
 * A terminal whose program names files of the workspace and web addresses,
 * on an engine with absolute paths: Command+click on macOS, or Ctrl+click
 * elsewhere, opens a file at its line, shows a folder in the Explorer, tells
 * in the status bar why a file outside the open folders does not open, and
 * opens a web address outside the app.
 */
export const TerminalLinks: Story = {
  args: {
    repositories: fileRepositories,
    onRemoteFileClass: async (target) =>
      'path' in target && target.path.endsWith('.js') ? 'executable' : 'other',
    onOpenSettings: undefined,
    onOpenLink: (url) => {
      window.openedLinks = [...(window.openedLinks ?? []), url]
    },
  },
  render: function Render(args) {
    const windows = args.platform === 'windows'
    const [files] = useState(() => sampleFiles())
    const [loose] = useState(() => sampleLooseFiles())
    const [terminal] = useState(() => linkTerminal(windows))
    const [settings] = useState(() => sampleSettings())
    const absolute = useMemo(
      () =>
        args.repositories?.map((repository) => ({
          ...repository,
          worktrees: repository.worktrees.map((worktree) => ({
            ...worktree,
            children: [
              ...worktree.children,
              { kind: 'file' as const, id: 'tt/page.HTML', name: 'page.HTML' },
            ],
            path: windows
              ? worktree.path.replace('~', 'C:').replaceAll('/', '\\')
              : worktree.path.replace('~', ''),
          })),
        })),
      [args.repositories, windows],
    )
    return (
      <SampleWorkbench
        {...args}
        repositories={absolute}
        settings={settings}
        terminals={[terminal]}
        files={files}
        looseFiles={loose}
        // A window of a remote engine changes no file outside the worktrees.
        remoteLooseFiles={{ ...loose, local: undefined }}
        changes={files.changes}
      />
    )
  },
}

export const TerminalLinksRemote: Story = {
  ...TerminalLinks,
  args: {
    ...TerminalLinks.args,
    engines: sampleEngines({ ...sampleEngineList, current: '1' }),
  },
}

export const TerminalLinkMenu: Story = {
  ...TerminalLinks,
  args: { ...TerminalLinks.args, platform: 'linux', windowControls },
}

/** A program gives a web hyperlink the address of another host as its label. */
export const TerminalLinkTarget: Story = { ...TerminalLinkMenu }

/**
 * The question before a file outside the open folders opens in a tab, which
 * the screen capture opens with Ctrl+click on the link of `/etc/hosts`.
 */
export const TerminalOutsideFile: Story = { ...TerminalLinkMenu }
export const TerminalOutsideFileLight: Story = {
  ...TerminalLinkMenu,
  globals: { colorScheme: 'light' },
}

/**
 * A terminal after a long test run, whose find bar opens on Command+F on
 * macOS and on Ctrl+Shift+F on Windows and Linux.
 */
export const TerminalFind: Story = {
  args: { repositories, expandedPaths, terminals: [findTerminal] },
}

/**
 * The question before a paste of more than one line into a terminal on
 * Windows, as Windows Terminal asks, which the screen capture opens.
 */
export const TerminalPasteWarning: Story = {
  args: { ...Terminal.args, platform: 'windows', windowControls },
}

/** A terminal on a session that changes its size late, as the engine does. */
export const TerminalSizes: Story = {
  render: TerminalScreenReader.render,
  args: { repositories, expandedPaths, terminals: [lateSizeTerminal] },
}

export const TerminalRemotePaste: Story = {
  render: TerminalScreenReader.render,
  args: {
    repositories,
    expandedPaths,
    platform: 'windows',
    windowControls,
    terminals: imageTerminals,
    engines: sampleEngines({ ...sampleEngineList, current: '1' }),
  },
}

/**
 * A terminal on a session of an engine on Windows, which takes the keyboard
 * modes of Windows Terminal: win32 input records and the Kitty keyboard
 * protocol.
 */
export const TerminalWindows: Story = {
  args: { repositories, expandedPaths, terminals: [windowsTerminal] },
}

/** Twenty terminal tabs, more than the WebGL contexts of a page. */
export const TerminalTabs: Story = {
  args: { repositories, expandedPaths, terminals: twentyTerminals },
}

/**
 * An agent in the active terminal opens a file at a line and starts another
 * agent. Both tabs open behind the terminal, which keeps the keyboard, and
 * the status bar tells the last action, with Show. The screen test sends the
 * two actions as the engine would (`docs/architecture/workbench.md`, "IDE
 * actions of agents").
 */
export const AgentActions: Story = {
  args: {
    repositories: fileRepositories,
    expandedPaths,
    onOpenSettings: undefined,
  },
  render: function Render(args) {
    const [files] = useState(() => sampleFiles())
    const [actions] = useState(() => sampleAgentActions())
    const [shown, setShown] = useState(() => terminals.slice(0, 1))
    // The engine adds a launched terminal to the session list.
    useEffect(
      () =>
        actions.subscribe((event) => {
          if (event.event === 'session.created')
            setShown((list) => [...list, launchedTerminal])
        }),
      [actions],
    )
    return (
      <SampleWorkbench
        {...args}
        files={files}
        changes={files.changes}
        terminals={shown}
        agentActions={actions}
      />
    )
  },
}
export const AgentActionsLight: Story = {
  ...AgentActions,
  globals: { colorScheme: 'light' },
}
export const AgentActionsReflow320: Story = { ...AgentActions }

/** The same terminal tabs in the light theme. */
export const TerminalLight: Story = {
  args: { repositories, expandedPaths, terminals },
  globals: { colorScheme: 'light' },
}

/**
 * The Welcome tab with the recent workspaces of the engine, and a terminal
 * session of no workspace, from an engine of an earlier version.
 */
export const RecentWorkspaces: Story = {
  args: {
    recentWorkspaces,
    onOpenRecentWorkspace: fn(),
    onOpenWorkspace: fn(),
    otherTerminals,
    onShowTerminal: showTerminal,
  },
  render: function Render(args) {
    const [session, setSession] = useState<(typeof otherTerminals)[number]>()
    return (
      <SampleWorkbench
        {...args}
        terminals={session ? [session] : []}
        requestedTerminal={session?.id}
        onShowTerminal={(next) => {
          args.onShowTerminal?.(next)
          setSession(next)
        }}
      />
    )
  },
}

/** The same Welcome tab in the light theme. */
export const RecentWorkspacesLight: Story = {
  args: RecentWorkspaces.args,
  globals: { colorScheme: 'light' },
}

/** The list of the Workspaces stories, which a test can change. */
const workspaceSwitch = workspaceListStore()

/**
 * The Workspaces view, which the screen capture opens: the recent
 * workspaces of the local engine and three saved remote engines without
 * windows. One lists a workspace, one is offline and one refuses access.
 */
export const WorkspaceSwitch: Story = {
  beforeEach: () => workspaceSwitch.reset(),
  render: function Render(args) {
    const [engines] = useState(() => sampleEngines(workspaceEngines))
    const list = useSyncExternalStore(
      workspaceSwitch.subscribe,
      workspaceSwitch.get,
    )
    return <SampleWorkbench {...args} engines={engines} workspaceList={list} />
  },
}

/** The same view in the light theme. */
export const WorkspaceSwitchLight: Story = {
  beforeEach: WorkspaceSwitch.beforeEach,
  render: WorkspaceSwitch.render,
  globals: { colorScheme: 'light' },
}

/** The menu of a workspace with a terminal, which it cannot remove. */
export const WorkspaceSwitchMenu: Story = {
  beforeEach: WorkspaceSwitch.beforeEach,
  render: WorkspaceSwitch.render,
}

/** The view in the drawer of a window 320 pixels wide. */
export const WorkspaceSwitchReflow320: Story = {
  beforeEach: WorkspaceSwitch.beforeEach,
  render: WorkspaceSwitch.render,
}

/** The Switch workspace list of the palette. */
export const WorkspaceSwitchPalette: Story = {
  beforeEach: WorkspaceSwitch.beforeEach,
  render: WorkspaceSwitch.render,
}

/** The list of the Workspaces view that opens again, which a test can end. */
const refreshingSwitch = workspaceListStore(false, true)

/**
 * The Workspaces view that opens again: each section shows the last answer
 * of its engine and keeps its count until the new answer.
 */
export const WorkspacesRefreshing: Story = {
  beforeEach: () => refreshingSwitch.reset(),
  render: function Render(args) {
    const [engines] = useState(() => sampleEngines(workspaceEngines))
    const list = useSyncExternalStore(
      refreshingSwitch.subscribe,
      refreshingSwitch.get,
    )
    return <SampleWorkbench {...args} engines={engines} workspaceList={list} />
  },
}

/** The same view in the light theme. */
export const WorkspacesRefreshingLight: Story = {
  beforeEach: WorkspacesRefreshing.beforeEach,
  render: WorkspacesRefreshing.render,
  globals: { colorScheme: 'light' },
}

/** The list of the Workspaces stories of a window on Build box. */
const remoteSwitch = workspaceListStore(true)

/**
 * A window on Build box keeps the local section and its rows.
 */
export const WorkspaceSwitchRemote: Story = {
  beforeEach: () => remoteSwitch.reset(),
  render: function Render(args) {
    const [engines] = useState(() =>
      sampleEngines({ ...workspaceEngines, current: 'build' }),
    )
    const [settings] = useState(() => sampleSettings())
    const list = useSyncExternalStore(remoteSwitch.subscribe, remoteSwitch.get)
    return (
      <SampleWorkbench
        {...args}
        engines={engines}
        settings={settings}
        onOpenSettings={undefined}
        workspaceList={list}
      />
    )
  },
}

/** The same view in the light theme. */
export const WorkspaceSwitchRemoteLight: Story = {
  beforeEach: WorkspaceSwitchRemote.beforeEach,
  render: WorkspaceSwitchRemote.render,
  globals: { colorScheme: 'light' },
}

/**
 * The view of a window on Build box, an engine older than this desktop: the
 * header of its section has Server update available.
 */
export const WorkspaceSwitchRemoteUpdate: Story = {
  beforeEach: WorkspaceSwitchRemote.beforeEach,
  render: WorkspaceSwitchRemote.render,
  args: {
    engineRelease: '0.9.0',
    engineVersion: '0.9.0-dev.3+abc1234',
    about: sampleAbout,
  },
}

/** The view of a window on Build box in the drawer of a window 320 pixels wide. */
export const WorkspaceSwitchRemoteReflow320: Story = {
  beforeEach: WorkspaceSwitchRemote.beforeEach,
  render: WorkspaceSwitchRemote.render,
}

/** The remote folder picker starts at the folder of the current workspace. */
export const WorkspaceSwitchRemoteFolders: Story = {
  beforeEach: WorkspaceSwitchRemote.beforeEach,
  render: WorkspaceSwitchRemote.render,
}

/**
 * Two workspaces with their tabs: Recent on the Welcome tab opens the other
 * one, whose tabs take the place of the tabs of the first. The kept states
 * are in `window.savedWorkspaces`.
 */
export const Workspaces: Story = {
  args: {
    mail: sampleMail(),
    repositories: fileRepositories,
    expandedPaths,
    recentWorkspaces,
    onRemoveProject: removeProject,
    onAddProject: fn(),
  },
  render: function Render(args) {
    const [files] = useState(() => {
      const created = sampleFiles()
      window.sampleFiles = created
      return created
    })
    const kept = useRef(workspaceStates())
    const [key, setKey] = useState(recentWorkspaces[0]!.id)
    const [switching, setSwitching] = useState<Switching>()
    const [progress] = useState(() => new SwitchProgress(setSwitching))
    const workspace = useMemo(
      () => ({
        key,
        state: kept.current[key],
        save: (saved: string, state: WorkspaceTabs) => {
          if (window.refuseWorkspaceSave)
            throw new Error(window.refuseWorkspaceSave)
          kept.current[saved] = state
          window.savedWorkspaces = { ...kept.current }
        },
      }),
      [key],
    )
    return (
      <SampleWorkbench
        {...args}
        files={files}
        changes={files.changes}
        workspace={workspace}
        terminals={workspaceTerminals[key]}
        switching={switching}
        // A switch with its progress, as the switches of the app make it
        // (`WorkspaceSwitch`), which takes the time that a test sets.
        onOpenRecentWorkspace={(next) => {
          const end = progress.start(next.name)
          setTimeout(() => {
            setKey(next.id)
            end()
          }, window.openDelay ?? 0)
        }}
      />
    )
  },
}

/** The workbench with the tabs of a sample workspace, its files and its pages. */
function TabsWorkbench({
  tabs,
  ...args
}: SampleWorkbenchProps & { tabs: () => WorkspaceTabs }) {
  const [files] = useState(() => sampleFiles())
  const [browser] = useState(() => sampleBrowser())
  const [workspace] = useState(() => ({
    key: '~/code/vvorkflow.terminal-tabs',
    state: tabs(),
    save: () => {},
  }))
  return (
    <SampleWorkbench
      {...args}
      files={files}
      changes={files.changes}
      browser={browser}
      workspace={workspace}
    />
  )
}

/**
 * Tabs with long titles: each tab ends at `--vv-tab-max-w` with an ellipsis,
 * and a file tab keeps its suffix. The screen capture shows the tooltip of a
 * review, with its whole title and its path.
 */
export const LongTabNames: Story = {
  args: {
    repositories: fileRepositories,
    expandedPaths,
    terminals: [longTitleTerminal],
    onOpenSettings: undefined,
  },
  render: (args) => <TabsWorkbench {...args} tabs={longTabs} />,
}

/** The same long tabs in the light theme. */
export const LongTabNamesLight: Story = {
  ...LongTabNames,
  globals: { colorScheme: 'light' },
}

/** The same long tabs at 320 px, where one tab never passes its group. */
export const LongTabNamesReflow320: Story = { ...LongTabNames }

/**
 * More tabs than a row shows, in two groups: the row scrolls, and the active
 * tab shows.
 */
export const ManyTabs: Story = {
  args: {
    repositories: fileRepositories,
    expandedPaths,
    terminals,
    onOpenSettings: undefined,
  },
  render: (args) => <TabsWorkbench {...args} tabs={manyTabs} />,
}

/** The same tabs in the light theme. */
export const ManyTabsLight: Story = {
  ...ManyTabs,
  globals: { colorScheme: 'light' },
}

/** The same tabs at 320 px. */
export const ManyTabsReflow320: Story = { ...ManyTabs }

/**
 * The icons of many file types: a language or a tool icon, or else the icon
 * of a category, in the Explorer and in the tabs. A git status still colors
 * only the name.
 */
export const FileIcons: Story = {
  args: {
    repositories: fileTypeRepositories,
    expandedPaths: fileTypeExpandedPaths,
    terminals: [],
    onOpenSettings: undefined,
  },
  render: (args) => <TabsWorkbench {...args} tabs={fileTypeTabs} />,
}

/** The same icons in the light theme. */
export const FileIconsLight: Story = {
  ...FileIcons,
  globals: { colorScheme: 'light' },
}

/**
 * Pinned tabs at the start of the tab strip, with their pins, and three
 * other tabs. The screen capture of the menu opens the menu of a tab.
 */
export const PinnedTabs: Story = {
  args: {
    repositories: fileRepositories,
    expandedPaths,
    terminals: terminals.filter(({ id }) => id === 'shell-terminal-tabs'),
    onOpenSettings: undefined,
  },
  render: (args) => <TabsWorkbench {...args} tabs={pinnedTabs} />,
}

/** The same tabs in the light theme. */
export const PinnedTabsLight: Story = {
  ...PinnedTabs,
  globals: { colorScheme: 'light' },
}

/** The menu of a tab, with the pin, the closes and the paths. */
export const PinnedTabsMenu: Story = { ...PinnedTabs }

/** The same tabs at 320 px. */
export const PinnedTabsReflow320: Story = { ...PinnedTabs }

/**
 * One file in two groups, after Split editor right: both panes show one text,
 * and each keeps its own cursor and scroll position.
 */
export const SplitFile: Story = {
  args: {
    repositories: fileRepositories,
    expandedPaths,
    terminals: [],
    onOpenSettings: undefined,
  },
  render: (args) => <TabsWorkbench {...args} tabs={splitFile} />,
}

/** The same panes in the light theme. */
export const SplitFileLight: Story = {
  ...SplitFile,
  globals: { colorScheme: 'light' },
}

/**
 * A notice in the status bar: a problem with the workspace file, with its
 * actions. The editor area keeps its place and size.
 */
export const Notice: Story = {
  ...Workspaces,
  args: {
    ...Workspaces.args,
    syncProblem: {
      message:
        'Cannot read ~/code/vvorkflow.vvorkflow-workspace: the engine refused the read. The last valid projects and settings stay until the file is valid again.',
      retry: fn(),
      dismiss: fn(),
    },
  },
}
export const NoticeLight: Story = {
  ...Notice,
  globals: { colorScheme: 'light' },
}
export const NoticeReflow320: Story = { ...Notice }

/** The current notice and two errors that it covers, newest first. */
export const Notifications: Story = {
  ...Notice,
  args: {
    ...Notice.args,
    reconnecting: true,
    terminalProblem:
      'Cannot restore the terminal session.\nThe engine did not answer.',
  },
}
export const NotificationsLight: Story = {
  ...Notifications,
  globals: { colorScheme: 'light' },
}
export const NotificationsReflow320: Story = { ...Notifications }

/** Clear all leaves the live connection notice on the status bar. */
export const NotificationsCleared: Story = { ...Notifications }

/**
 * The notice while the window restores its connection to the engine, after
 * a probe that did not reach it. It has no action: it goes when the engine
 * answers.
 */
export const Reconnecting: Story = {
  ...Workspaces,
  args: { ...Workspaces.args, reconnecting: true },
}

/**
 * The notice of a file tab: the screen test edits scratch.md, and another
 * program changes it on the disk. The notice is in the status bar, and the
 * tab shows that it has one.
 */
export const FileNotice: Story = { ...Files }
export const FileNoticeLight: Story = {
  ...Files,
  globals: { colorScheme: 'light' },
}
export const FileNoticeReflow320: Story = { ...Files }
