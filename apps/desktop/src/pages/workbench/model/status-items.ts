import { engineStatus } from './engines'
import { languageOf } from './languages'
import { commandName } from './shortcuts'
import { windowZoomLabel } from './zoom'

/** The icon of an item of the status bar, which the window draws. */
export type StatusIcon =
  'server-update' | 'remote-engine' | 'local-engine' | 'workspace' | 'update'

/** An item of the status bar, before the window draws its icon. */
export interface StatusEntry {
  id: string
  label: string
  icon?: StatusIcon
  /**
   * A longer text, in the tooltip and for assistive technology. The visible
   * label stays at the start of the accessible name.
   */
  description?: string
  onClick?: () => void
}

/** What the items of the status bar of the window tell. */
export interface StatusFacts {
  /** The engine of the window, when the window has the list of the engines. */
  engine?: {
    name: string
    /** The release of the engine of the window. */
    version?: string
    /** The release of the earlier engine that runs the terminal of the active tab. */
    terminalVersion?: string
    remote: boolean
    /** The remote engine is older than the app. */
    serverUpdate: boolean
    reveal: () => void
  }
  /** The workspace, when the window has the list of the workspaces. */
  workspace?: { project?: string; reveal: () => void }
  /** The file of the active code editor, for its language mode. */
  language?: {
    path: string
    /** The language that the user chose for the tab. */
    override?: string
    associations?: Record<string, string>
    choose: () => void
  }
  /** The zoom level of the windows; 0 is no zoom. */
  windowZoom: number
  resetWindowZoom: () => void
  /** The font size of the terminal of the active tab, when the user zoomed it. */
  terminalZoom?: { fontSize: number; reset: () => void }
  /** The update of the app, with the problem of its last install. */
  update?: { version: string; problem?: string; install: () => void }
}

/**
 * The items of the status bar: the engine, the workspace and the items of
 * the app at the start; the language mode, the items of the app, the zoom
 * and the update at the end.
 */
export function statusItems<Extra>(
  facts: StatusFacts,
  extra: { start?: readonly Extra[]; end?: readonly Extra[] } = {},
): { start: (StatusEntry | Extra)[]; end: (StatusEntry | Extra)[] } {
  const { engine, workspace, language, terminalZoom, update } = facts
  const start: (StatusEntry | Extra)[] = []
  // The engine item names the release of the engine that runs the terminal
  // of the active tab, when an earlier engine runs it
  // (docs/architecture/workbench.md, "Workspaces view", rule 11).
  if (engine)
    start.push({
      id: 'engine',
      ...engineStatus(
        engine.name,
        engine.version,
        engine.terminalVersion,
        engine.serverUpdate,
      ),
      icon: engine.serverUpdate
        ? 'server-update'
        : engine.remote
          ? 'remote-engine'
          : 'local-engine',
      onClick: engine.reveal,
    })
  if (workspace)
    start.push({
      id: 'workspace',
      label: workspace.project ?? 'No workspace',
      icon: 'workspace',
      description: commandName('reveal-workspace'),
      onClick: workspace.reveal,
    })
  start.push(...(extra.start ?? []))
  const end: (StatusEntry | Extra)[] = []
  if (language)
    end.push({
      id: 'language',
      label: languageOf(
        language.path,
        language.associations,
        language.override,
      ),
      description: commandName('language-mode'),
      onClick: language.choose,
    })
  end.push(...(extra.end ?? []))
  if (facts.windowZoom)
    end.push({
      id: 'window-zoom',
      label: windowZoomLabel(facts.windowZoom),
      description: `Window zoom. ${commandName('zoom-reset')}`,
      onClick: facts.resetWindowZoom,
    })
  if (terminalZoom)
    end.push({
      id: 'terminal-zoom',
      label: `${terminalZoom.fontSize}px`,
      description: `Terminal font size. ${commandName('zoom-reset')}`,
      onClick: terminalZoom.reset,
    })
  if (update)
    end.push({
      id: 'update',
      label: update.problem ? 'Update failed' : `Update to ${update.version}`,
      icon: 'update',
      description: update.problem ?? 'Install it, and start the app again',
      onClick: update.install,
    })
  return { start, end }
}
