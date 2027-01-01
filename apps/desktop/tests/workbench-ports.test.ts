import { describe, expect, it } from 'vitest'
import { workbenchPorts, type WorkbenchArgs } from '../fixtures/workbench-ports'

// The stories keep one argument for each port of the workbench page, and
// one builder puts them in the groups of the page. A port that the builder
// leaves out would turn a feature off in each story.

/** A value that names its argument. */
const arg = (name: string) => ({ arg: name }) as never

describe('the ports of the workbench stories', () => {
  it('put each argument in one group of the page', () => {
    // `Required` makes the type check fail for an argument that this list
    // does not have.
    const args: Required<WorkbenchArgs> = {
      platform: arg('platform'),
      windowControls: arg('windowControls'),
      context: arg('context'),
      about: arg('about'),
      notices: arg('notices'),
      status: arg('status'),
      updates: arg('updates'),
      menuBar: arg('menuBar'),
      browser: arg('browser'),
      onOpenLink: arg('onOpenLink'),
      reconnecting: arg('reconnecting'),
      connectionRefused: arg('connectionRefused'),
      baseProblem: arg('baseProblem'),
      switching: arg('switching'),
      syncProblem: arg('syncProblem'),
      terminalProblem: arg('terminalProblem'),
      engines: arg('engines'),
      engineError: arg('engineError'),
      engineVersion: arg('engineVersion'),
      engineRelease: arg('engineRelease'),
      engineProtocol: arg('engineProtocol'),
      enginePermissions: arg('enginePermissions'),
      journal: arg('journal'),
      projects: arg('projects'),
      workspace: arg('workspace'),
      recentWorkspaces: arg('recentWorkspaces'),
      workspaceList: arg('workspaceList'),
      projectErrors: arg('projectErrors'),
      onOpenRecentWorkspace: arg('onOpenRecentWorkspace'),
      onOpenWorkspace: arg('onOpenWorkspace'),
      onAddProject: arg('onAddProject'),
      onAddFolder: arg('onAddFolder'),
      onOpenPath: arg('onOpenPath'),
      onMoveProject: arg('onMoveProject'),
      onRemoveProject: arg('onRemoveProject'),
      onOpenProject: arg('onOpenProject'),
      onCreateProject: arg('onCreateProject'),
      onOpenFolder: arg('onOpenFolder'),
      onAddWorktree: arg('onAddWorktree'),
      files: arg('files'),
      looseFiles: arg('looseFiles'),
      remoteLooseFiles: arg('remoteLooseFiles'),
      chooseSavePath: arg('chooseSavePath'),
      git: arg('git'),
      changes: arg('changes'),
      explorer: arg('explorer'),
      repositories: arg('repositories'),
      expandedPaths: arg('expandedPaths'),
      fileDrops: arg('fileDrops'),
      transfers: arg('transfers'),
      externalEntryApps: arg('externalEntryApps'),
      onOpenExternalEntry: arg('onOpenExternalEntry'),
      onRemoteFileClass: arg('onRemoteFileClass'),
      onOpenFile: arg('onOpenFile'),
      terminals: arg('terminals'),
      requestedTerminal: arg('requestedTerminal'),
      otherTerminals: arg('otherTerminals'),
      onShowTerminal: arg('onShowTerminal'),
      terminalProfiles: arg('terminalProfiles'),
      defaultTerminalProfile: arg('defaultTerminalProfile'),
      onNewTerminal: arg('onNewTerminal'),
      onNewTerminalWith: arg('onNewTerminalWith'),
      externalTerminals: arg('externalTerminals'),
      onOpenExternalTerminal: arg('onOpenExternalTerminal'),
      onKillTerminal: arg('onKillTerminal'),
      agentActions: arg('agentActions'),
      mail: arg('mail'),
      pager: arg('pager'),
      listAgents: arg('listAgents'),
      agentHome: arg('agentHome'),
      agentUsage: arg('agentUsage'),
      agentLaunches: arg('agentLaunches'),
      settings: arg('settings'),
      settingsLayers: arg('settingsLayers'),
      onOpenSettings: arg('onOpenSettings'),
    }
    const placed = Object.values(workbenchPorts(args)).flatMap((group) =>
      Object.values(group as Record<string, { arg: string }>).map(
        (value) => value.arg,
      ),
    )
    expect(placed.toSorted()).toEqual(Object.keys(args).toSorted())
  })
})
