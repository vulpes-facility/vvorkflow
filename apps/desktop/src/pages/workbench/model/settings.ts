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

/** Where the settings stay, such as the app core. */
export interface SettingsSource {
  /** A different window saved app settings. Read them again. */
  subscribe?: (changed: () => void) => () => void
  chooseWorktreeRoot?: () => Promise<string | null>
  read: () => Promise<Settings>
  /** Keeps new settings, and gives them back. Rejects with the reason. */
  write: (settings: Settings) => Promise<Settings>
}
