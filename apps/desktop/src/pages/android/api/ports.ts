import { onBackButtonPress } from '@tauri-apps/api/app'
import {
  createSession,
  killSession,
  listDirectory,
  listProjects,
  listRecentWorkspaces,
  listSessions,
  openLink,
  readFile,
  readProjectSettings,
  searchFiles,
  searchText,
  terminalProfileFromSettings,
  thirdPartyNotices,
  writeFile,
} from '@/shared/api'
import type { Ports } from '../model/ports'
import {
  cancelCopy,
  checkCopy,
  computers,
  connect,
  decide,
  disconnect,
  draftCount,
  forget,
  openCopy,
  pair,
  resume,
} from './computers'
import { readChanges, readDiff } from './git'
import {
  appVersion,
  buildVersion,
  checkRelease,
  dismissedNotice,
  dismissNotice,
  openReleasePage,
} from './release'
import { androidSettings } from './settings-storage'
import { loadProjects, openProjects } from './workspace'

/**
 * The composition root of the Android UI: its ports on the engine client,
 * the commands of the app core, the Tauri API and the storage of the WebView.
 */
export const androidPorts: Ports = {
  engine: {
    listProjects,
    listRecentWorkspaces,
    listDirectory,
    readFile,
    writeFile,
    searchFiles,
    searchText,
    readProjectSettings,
    terminalProfileFromSettings,
    listSessions,
    createSession,
    killSession,
  },
  computers: {
    list: computers,
    pair,
    decide,
    forget,
    drafts: draftCount,
    connect,
    disconnect,
    resume,
  },
  copies: { check: checkCopy, open: openCopy, cancel: cancelCopy },
  workspaces: { open: openProjects, load: loadProjects },
  git: { changes: readChanges, diff: readDiff },
  app: {
    build: buildVersion,
    version: appVersion,
    checkRelease,
    openReleasePage,
    dismissedNotice,
    dismissNotice,
    thirdPartyNotices,
  },
  system: { openLink, onBack: onBackButtonPress },
  settings: androidSettings,
}
