import type {
  AddPanelPositionOptions,
  DockviewApi,
  DockviewGroupPanel,
  DockviewReadyEvent,
  IDockviewPanel,
} from 'dockview-react'
import type { TerminalSession } from '@/shared/api'
import { hostOf } from '../../model/browser'
import type { CloseGuard } from '../../model/close-guard'
import {
  tabOf,
  type WorkspaceTab,
  type WorkspaceTabs,
} from '../../model/workspace-tabs'
import type { Reveal } from '../editor/reveal'
import type { EditorTabParams } from './editor-tab'

/**
 * Opens a file, its diff with its text in `HEAD`, or its preview, in a tab
 * of the editor area, or shows its tab when it is open.
 */
export function openFile(
  api: DockviewApi,
  worktree: string,
  path: string,
  kind: 'file' | 'diff' | 'preview' = 'file',
  reveal?: Reveal,
) {
  const open = api.getPanel(filePanelId(kind, worktree, path))
  if (open) {
    if (reveal) open.api.updateParameters({ reveal })
    open.api.setActive()
    return
  }
  addFile(api, kind, worktree, path, reveal)
}

function filePanelId(kind: string, worktree: string, path: string): string {
  return `${kind}\0${worktree}\0${path}`
}

function addFile(
  api: DockviewApi,
  kind: 'file' | 'diff' | 'preview',
  worktree: string,
  path: string,
  reveal?: Reveal,
  position?: AddPanelPositionOptions,
): IDockviewPanel {
  const name = path.split('/').at(-1) ?? path
  const params: EditorTabParams = { kind, worktree, path, reveal }
  return api.addPanel({
    id: filePanelId(kind, worktree, path),
    component: kind,
    title:
      kind === 'diff'
        ? `${name} (changes)`
        : kind === 'preview'
          ? `${name} (preview)`
          : name,
    params,
    position,
  })
}

export function terminalPanelId(session: string): string {
  return `terminal:${session}`
}

function addTerminal(
  api: DockviewApi,
  session: TerminalSession,
  position?: AddPanelPositionOptions,
): IDockviewPanel {
  const params: EditorTabParams = { kind: 'terminal', sessionId: session.id }
  return api.addPanel({
    id: terminalPanelId(session.id),
    component: 'terminal',
    title: session.title,
    params,
    position,
  })
}

/** Opens a tab for each session with none; the last one is the active tab. */
export function openTerminals(api: DockviewApi, sessions: TerminalSession[]) {
  for (const session of sessions) {
    const open = api.getPanel(terminalPanelId(session.id))
    if (open) open.api.setActive()
    else addTerminal(api, session)
  }
}

/**
 * Closes the tabs of a workspace with no question: the window asked about
 * their unsaved edits before the change. The Welcome tab and the Settings
 * tab stay.
 */
export function closeWorkspaceTabs(api: DockviewApi, guard: CloseGuard) {
  for (const panel of [...api.panels]) {
    if (!tabOf(panel.params)) continue
    guard.mark(panel.id, undefined)
    panel.api.close()
  }
}

/**
 * Opens the tabs of the state of a workspace, each group to the right of the
 * last, with the active tab of each group. A terminal tab comes back only
 * for a session of `sessions`, which goes into `shown`.
 */
export function restoreTabs(
  api: DockviewApi,
  state: WorkspaceTabs | undefined,
  sessions: TerminalSession[],
  shown: Set<string>,
) {
  let previous: DockviewGroupPanel | undefined
  const actives: IDockviewPanel[] = []
  for (const group of state?.groups ?? []) {
    let target: DockviewGroupPanel | undefined
    let active: IDockviewPanel | undefined
    group.tabs.forEach((kept, index) => {
      const position: AddPanelPositionOptions | undefined = target
        ? { referenceGroup: target, direction: 'within' }
        : previous
          ? { referenceGroup: previous, direction: 'right' }
          : undefined
      const panel = addTab(api, kept, sessions, shown, position)
      if (!panel) return
      target = panel.group
      if (index === group.active) active = panel
    })
    if (target) previous = target
    if (active) actives.push(active)
  }
  // The active tab of the first group is the last to become active.
  for (const panel of actives.reverse()) panel.api.setActive()
}

function addTab(
  api: DockviewApi,
  kept: WorkspaceTab,
  sessions: TerminalSession[],
  shown: Set<string>,
  position: AddPanelPositionOptions | undefined,
): IDockviewPanel | undefined {
  if (kept.kind === 'terminal') {
    const session = sessions.find(({ id }) => id === kept.sessionId)
    if (!session || api.getPanel(terminalPanelId(session.id))) return
    shown.add(session.id)
    return addTerminal(api, session, position)
  }
  if (kept.kind === 'browser') {
    const id = `browser\0${kept.browserId}`
    if (api.getPanel(id)) return
    const params: EditorTabParams = {
      kind: 'browser',
      browserId: kept.browserId,
      url: kept.url,
    }
    return api.addPanel({
      id,
      component: 'browser',
      title: kept.url ? hostOf(kept.url) : 'Browser',
      params,
      position,
    })
  }
  if (api.getPanel(filePanelId(kept.kind, kept.worktree, kept.path))) return
  return addFile(api, kept.kind, kept.worktree, kept.path, undefined, position)
}

/** Opens the Settings tab, or shows the one that is open. */
export function openSettings(api: DockviewApi) {
  const open = api.getPanel('settings')
  if (open) {
    open.api.setActive()
    return
  }
  const params: EditorTabParams = { kind: 'settings' }
  api.addPanel({
    id: 'settings',
    component: 'settings',
    title: 'Settings',
    params,
  })
}

/** Opens a new browser tab, with a new id for its page. */
export function openBrowser(api: DockviewApi) {
  const browserId = `b-${crypto.randomUUID().slice(0, 8)}`
  const params: EditorTabParams = { kind: 'browser', browserId }
  api.addPanel({
    id: `browser\0${browserId}`,
    component: 'browser',
    title: 'Browser',
    params,
  })
}

export function openWelcome(event: DockviewReadyEvent) {
  const params: EditorTabParams = { kind: 'welcome' }
  event.api.addPanel({
    id: 'welcome',
    component: 'welcome',
    title: 'Welcome',
    params,
  })
}
