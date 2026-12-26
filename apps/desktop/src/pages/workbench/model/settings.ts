import type { ColorTheme } from '@/shared/lib'

export type { ColorTheme }

/** A new request can reveal a category in the existing Settings tab. */
export interface SettingsRequest {
  category?: 'engine' | 'harnesses' | 'plugins'
}

/** The settings of the app (`docs/architecture.md`, "Tools", "Settings"). */
export type Whitespace = 'none' | 'selection' | 'trailing' | 'all'

export interface EditorOptions {
  editorWordWrap?: boolean
  editorTabSize?: number | null
  editorWhitespace?: Whitespace
}

/** A project overrides its workspace, which overrides the app. */
export function resolveEditorSettings(
  app?: EditorOptions,
  workspace?: EditorOptions,
  project?: EditorOptions,
) {
  return {
    wordWrap:
      project?.editorWordWrap ??
      workspace?.editorWordWrap ??
      app?.editorWordWrap ??
      false,
    tabSize:
      project?.editorTabSize ??
      workspace?.editorTabSize ??
      app?.editorTabSize ??
      undefined,
    whitespace:
      project?.editorWhitespace ??
      workspace?.editorWhitespace ??
      app?.editorWhitespace ??
      'none',
  }
}

export type EditorPatch = {
  [K in keyof EditorOptions]?: NonNullable<EditorOptions[K]>
}

export type PagerAgentGrouping = 'workspace' | 'machine' | 'none'

export interface Settings extends EditorOptions {
  editorFontFamily?: string | null
  editorFontSize?: number | null
  editorLineHeight?: number | null
  terminalFontFamily?: string | null
  terminalFontSize?: number | null
  terminalLineHeight?: number | null
  terminalScrollback?: number | null
  terminalCursorStyle?: 'block' | 'underline' | 'bar'
  worktreeRoot?: string | null
  approvedWorktrees?: { engine: string | null; project: string; path: string }[]
  associations?: Record<string, string>
  agentCommands?: Record<string, { program: string; args: string | string[] }>
  hotkeys?: Record<string, string>
  stopEngineWhenIdle?: boolean
  /**
   * Whether a file that a single click, a match of the search or Quick Open
   * opens shows in the preview tab of its group, which the next one replaces.
   */
  previewTabs?: boolean
  pagerAgentGrouping?: PagerAgentGrouping
  colorTheme: ColorTheme
  /** Whether the terminals keep a text for screen readers. */
  terminalScreenReader: boolean
  /**
   * The name of the profile of a new terminal, or `null` for the default
   * profile of the engine.
   */
  terminalProfile: string | null
  /**
   * The id of the terminal app that opens a folder outside the app, or
   * `null` for the default app of the operating system.
   */
  externalTerminal: string | null
  /**
   * The zoom level of the windows, from -4 to 5, or `null` for level 0
   * (docs/architecture/workbench.md, "Zoom").
   */
  windowZoom?: number | null
}

export const DEFAULT_SETTINGS = {
  editorWordWrap: false,
  editorWhitespace: 'none',
  terminalCursorStyle: 'block',
  stopEngineWhenIdle: false,
  previewTabs: true,
  pagerAgentGrouping: 'workspace',
  colorTheme: 'system',
  terminalScreenReader: false,
  terminalProfile: null,
  externalTerminal: null,
} satisfies Settings

/** A terminal app of the computer, which opens a folder outside the app. */
export interface ExternalTerminalApp {
  id: string
  name: string
  /** Whether the operating system names this app as its terminal. */
  default: boolean
}

/**
 * A layer of the settings under the app: the current workspace, or a project
 * of it (`docs/architecture.md`, "Tools", "Settings"). A missing value inherits the parent setting.
 */
export interface SettingsLayer {
  worktrees?: string[]
  editor?: EditorOptions
  setEditor?: (patch: EditorPatch) => Promise<void>
  id: string
  /** The name of its control, such as `Workspace vvorkflow`. */
  label: string
  /**
   * The terminal profile of the layer, or `null` when the layer leaves it to
   * the layer above.
   */
  terminalProfile: string | null
  /** Keeps a new terminal profile of the layer. Rejects with the reason. */
  setTerminalProfile: (profile: string | null) => Promise<void>
}

/** A checkout of a project on an engine that the user approved. */
export type WorktreeApproval = NonNullable<
  Settings['approvedWorktrees']
>[number]

/** The approvals to take away and to add, as one change. */
export interface ApprovalChange {
  add?: WorktreeApproval[]
  remove?: WorktreeApproval[]
}

type Patch<T> = T extends readonly unknown[]
  ? T
  : T extends Record<string, infer V>
    ? Record<string, V | null>
    : T

/**
 * A change of the app settings, which the app core applies to the settings
 * of now (`docs/architecture/workbench.md`, "Settings", rule 2): a JSON
 * Merge Patch (RFC 7396) with only the settings that changed, where a map
 * has only its changed entries and `null` takes a setting or an entry away.
 * `approvedWorktrees` has the approvals of all engines, so its change names
 * each approval to add or to take away.
 */
export type SettingsPatch = {
  [K in Exclude<keyof Settings, 'approvedWorktrees'>]?: Patch<
    NonNullable<Settings[K]>
  > | null
} & { approvedWorktrees?: ApprovalChange }

/** Where the settings stay, such as the app core. */
export interface SettingsSource {
  /** Another window or the app core changed the settings. Read them again. */
  subscribe?: (changed: () => void) => () => void
  chooseWorktreeRoot?: () => Promise<string | null>
  read: () => Promise<Settings>
  /**
   * Applies a change to the settings of now, and gives the settings back.
   * Rejects with the reason.
   */
  write: (patch: SettingsPatch) => Promise<Settings>
}

const same = (a: unknown, b: unknown) =>
  a === b || JSON.stringify(a) === JSON.stringify(b)
const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const without = (list: WorktreeApproval[], entries: WorktreeApproval[] = []) =>
  list.filter((entry) => !entries.some((other) => same(entry, other)))

/**
 * The change from `base`, the settings that a window shows, to `next`: only
 * what the window changed, so that the app core keeps each other setting as
 * it is now, also one that another window or the app core changed since.
 */
export function settingsPatch(base: Settings, next: Settings): SettingsPatch {
  const patch: Record<string, unknown> = {}
  const before = base as unknown as Record<string, unknown>
  const after = next as unknown as Record<string, unknown>
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const old = before[key]
    const now = after[key]
    if (same(old, now)) continue
    if (key === 'approvedWorktrees') {
      const add = without(next.approvedWorktrees ?? [], base.approvedWorktrees)
      const remove = without(
        base.approvedWorktrees ?? [],
        next.approvedWorktrees,
      )
      patch[key] = {
        ...(add.length ? { add } : {}),
        ...(remove.length ? { remove } : {}),
      }
    } else if (isMap(old) && isMap(now)) {
      const entries: Record<string, unknown> = {}
      for (const name of new Set([...Object.keys(old), ...Object.keys(now)]))
        if (!same(old[name], now[name])) entries[name] = now[name] ?? null
      patch[key] = entries
    } else patch[key] = now ?? null
  }
  return patch as SettingsPatch
}

/**
 * The settings after `patch`, as the app core applies it: `null` gives a
 * setting its default, and an approval comes once.
 */
export function applySettingsPatch(
  current: Settings,
  patch: SettingsPatch,
): Settings {
  const next: Record<string, unknown> = { ...current }
  const defaults: Record<string, unknown> = DEFAULT_SETTINGS
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'approvedWorktrees') {
      const change = value as ApprovalChange
      const kept = without(current.approvedWorktrees ?? [], change.remove)
      for (const entry of change.add ?? [])
        if (!kept.some((other) => same(entry, other))) kept.push(entry)
      next[key] = kept
    } else if (value === null) next[key] = defaults[key] ?? null
    else if (isMap(value) && isMap(next[key])) {
      const map = { ...next[key] }
      for (const [name, entry] of Object.entries(value))
        if (entry === null) delete map[name]
        else map[name] = entry
      next[key] = map
    } else next[key] = value
  }
  return next as unknown as Settings
}
