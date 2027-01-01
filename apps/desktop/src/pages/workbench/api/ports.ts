import {
  aboutApp,
  agentHome,
  externalEntryApps,
  gitSource,
  isTauri,
  listAgents,
  openExternalEntry,
  openLink,
  remoteFileClass,
  thirdPartyNotices,
} from '@/shared/api'
import type { Platform } from '@/shared/lib'
import type {
  AgentPort,
  AppPort,
  EnginePort,
  FilePort,
  SettingsPort,
} from '../ui/ports'
import { appSettings } from './app-settings'
import { appUpdates } from './app-updates'
import { browserPages } from './browser-pages'
import { engineConnections } from './engine-connections'
import {
  engineFiles,
  engineLooseFiles,
  engineRemoteLooseFiles,
} from './engine-files'
import {
  engineLaunches,
  engineMail,
  pagerSources,
  engineUsage,
  ideWatch,
  worktreeWatch,
} from './engine-stream'
import { fileDrops } from './file-drops'
import { remoteTransfers } from './remote-transfers'
import { systemMenuBar } from './menu-bar'
import { chooseSavePath } from './save-dialog'

/** The ports of the app core and the system, which only the app has. */
export interface NativePorts {
  app: Omit<AppPort, 'platform' | 'windowControls' | 'context' | 'status'>
  engines: Pick<EnginePort, 'source'>
  files: Omit<FilePort, 'explorer' | 'repositories' | 'expandedPaths'>
  agents: AgentPort
  settings: Pick<SettingsPort, 'source'>
  /** Gives the window the actions of agents in the workspace `key`. */
  watchAgents: (key: string | undefined) => void
}

/**
 * The ports of the app core and the system for a window on `platform`, or
 * none in a browser, such as the stories, where the page turns their
 * features off.
 */
export function nativePorts(platform: Platform): NativePorts | undefined {
  if (!isTauri()) return undefined
  return {
    app: {
      about: aboutApp,
      notices: thirdPartyNotices,
      updates: appUpdates,
      menuBar: platform === 'macos' ? systemMenuBar : undefined,
      browser: browserPages,
      openLink: (url) => void openLink(url).catch(() => {}),
    },
    engines: { source: engineConnections },
    files: {
      source: engineFiles,
      loose: engineLooseFiles,
      remoteLoose: engineRemoteLooseFiles,
      chooseSavePath,
      git: gitSource,
      changes: worktreeWatch,
      drops: fileDrops,
      transfers: remoteTransfers,
      externalApps: externalEntryApps,
      openExternal: openExternalEntry,
      remoteClass: remoteFileClass,
    },
    agents: {
      actions: ideWatch,
      mail: engineMail,
      pager: pagerSources,
      list: listAgents,
      home: agentHome,
      usage: engineUsage,
      launches: engineLaunches,
    },
    settings: { source: appSettings },
    watchAgents: (key) => ideWatch.watch(key),
  }
}
