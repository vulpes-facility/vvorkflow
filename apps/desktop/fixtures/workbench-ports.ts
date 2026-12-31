// The ports of the workbench page from the flat arguments of the stories. It
// never goes into `src/`: the stories keep one argument for each port, and
// only this file knows the groups (`src/pages/workbench/ui/ports.ts`).
import type {
  AgentPort,
  AppPort,
  ConnectionPort,
  EnginePort,
  FilePort,
  SettingsPort,
  TerminalPort,
  WorkspacePort,
  WorkbenchPorts,
} from '../src/pages/workbench'

/** The arguments of a workbench story: each port of the page, by its own name. */
export interface WorkbenchArgs {
  platform: AppPort['platform']
  windowControls?: AppPort['windowControls']
  context?: AppPort['context']
  about?: AppPort['about']
  notices?: AppPort['notices']
  status?: AppPort['status']
  updates?: AppPort['updates']
  menuBar?: AppPort['menuBar']
  browser?: AppPort['browser']
  onOpenLink?: AppPort['openLink']
  reconnecting?: ConnectionPort['reconnecting']
  connectionRefused?: ConnectionPort['refused']
  baseProblem?: ConnectionPort['baseProblem']
  switching?: ConnectionPort['switching']
  syncProblem?: ConnectionPort['syncProblem']
  terminalProblem?: ConnectionPort['terminalProblem']
  engines?: EnginePort['source']
  engineError?: EnginePort['error']
  engineVersion?: EnginePort['version']
  engineRelease?: EnginePort['release']
  engineProtocol?: EnginePort['protocol']
  enginePermissions?: EnginePort['permissions']
  journal?: WorkspacePort['journal']
  projects: WorkspacePort['projects']
  workspace?: WorkspacePort['current']
  recentWorkspaces?: WorkspacePort['recent']
  workspaceList?: WorkspacePort['list']
  projectErrors?: WorkspacePort['errors']
  onOpenRecentWorkspace?: WorkspacePort['openRecent']
  onOpenWorkspace?: WorkspacePort['openWorkspace']
  onAddProject?: WorkspacePort['addProject']
  onAddFolder?: WorkspacePort['addFolder']
  onOpenPath?: WorkspacePort['openPath']
  onMoveProject?: WorkspacePort['moveProject']
  onRemoveProject?: WorkspacePort['removeProject']
  onOpenProject?: WorkspacePort['openProject']
  onCreateProject?: WorkspacePort['createProject']
  onOpenFolder?: WorkspacePort['openFolder']
  onAddWorktree?: WorkspacePort['addWorktree']
  files?: FilePort['source']
  looseFiles?: FilePort['loose']
  remoteLooseFiles?: FilePort['remoteLoose']
  chooseSavePath?: FilePort['chooseSavePath']
  git?: FilePort['git']
  changes?: FilePort['changes']
  explorer?: FilePort['explorer']
  repositories?: FilePort['repositories']
  expandedPaths?: FilePort['expandedPaths']
  fileDrops?: FilePort['drops']
  transfers?: FilePort['transfers']
  externalEntryApps?: FilePort['externalApps']
  onOpenExternalEntry?: FilePort['openExternal']
  onRemoteFileClass?: FilePort['remoteClass']
  onOpenFile?: FilePort['opened']
  terminals?: TerminalPort['sessions']
  requestedTerminal?: TerminalPort['requested']
  otherTerminals?: TerminalPort['others']
  onShowTerminal?: TerminalPort['show']
  terminalProfiles?: TerminalPort['profiles']
  defaultTerminalProfile?: TerminalPort['defaultProfile']
  onNewTerminal?: TerminalPort['open']
  onNewTerminalWith?: TerminalPort['openWith']
  externalTerminals?: TerminalPort['externalApps']
  onOpenExternalTerminal?: TerminalPort['openExternal']
  onKillTerminal?: TerminalPort['kill']
  agentActions?: AgentPort['actions']
  mail?: AgentPort['mail']
  pager?: AgentPort['pager']
  listAgents?: AgentPort['list']
  agentHome?: AgentPort['home']
  agentUsage?: AgentPort['usage']
  agentLaunches?: AgentPort['launches']
  settings?: SettingsPort['source']
  settingsLayers?: SettingsPort['layers']
  onOpenSettings?: SettingsPort['open']
}

/** The ports of the page for the arguments of a story. */
export function workbenchPorts(args: WorkbenchArgs): WorkbenchPorts {
  return {
    app: {
      platform: args.platform,
      windowControls: args.windowControls,
      context: args.context,
      about: args.about,
      notices: args.notices,
      status: args.status,
      updates: args.updates,
      menuBar: args.menuBar,
      browser: args.browser,
      openLink: args.onOpenLink,
    },
    connection: {
      reconnecting: args.reconnecting,
      refused: args.connectionRefused,
      baseProblem: args.baseProblem,
      switching: args.switching,
      syncProblem: args.syncProblem,
      terminalProblem: args.terminalProblem,
    },
    engines: {
      source: args.engines,
      error: args.engineError,
      version: args.engineVersion,
      release: args.engineRelease,
      protocol: args.engineProtocol,
      permissions: args.enginePermissions,
    },
    workspaces: {
      journal: args.journal,
      projects: args.projects,
      current: args.workspace,
      recent: args.recentWorkspaces,
      list: args.workspaceList,
      errors: args.projectErrors,
      openRecent: args.onOpenRecentWorkspace,
      openWorkspace: args.onOpenWorkspace,
      addProject: args.onAddProject,
      addFolder: args.onAddFolder,
      openPath: args.onOpenPath,
      moveProject: args.onMoveProject,
      removeProject: args.onRemoveProject,
      openProject: args.onOpenProject,
      createProject: args.onCreateProject,
      openFolder: args.onOpenFolder,
      addWorktree: args.onAddWorktree,
    },
    files: {
      source: args.files,
      loose: args.looseFiles,
      remoteLoose: args.remoteLooseFiles,
      chooseSavePath: args.chooseSavePath,
      git: args.git,
      changes: args.changes,
      explorer: args.explorer,
      repositories: args.repositories,
      expandedPaths: args.expandedPaths,
      drops: args.fileDrops,
      transfers: args.transfers,
      externalApps: args.externalEntryApps,
      openExternal: args.onOpenExternalEntry,
      remoteClass: args.onRemoteFileClass,
      opened: args.onOpenFile,
    },
    terminals: {
      sessions: args.terminals,
      requested: args.requestedTerminal,
      others: args.otherTerminals,
      show: args.onShowTerminal,
      profiles: args.terminalProfiles,
      defaultProfile: args.defaultTerminalProfile,
      open: args.onNewTerminal,
      openWith: args.onNewTerminalWith,
      externalApps: args.externalTerminals,
      openExternal: args.onOpenExternalTerminal,
      kill: args.onKillTerminal,
    },
    agents: {
      actions: args.agentActions,
      mail: args.mail,
      pager: args.pager,
      list: args.listAgents,
      home: args.agentHome,
      usage: args.agentUsage,
      launches: args.agentLaunches,
    },
    settings: {
      source: args.settings,
      layers: args.settingsLayers,
      open: args.onOpenSettings,
    },
  }
}
