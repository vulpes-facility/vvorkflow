/** The color theme of the app: the theme of the system, or one of its own. */
export type ColorTheme = 'system' | 'light' | 'dark'

/** A new request can reveal a category in the existing Settings tab. */
export interface SettingsRequest {
  category?: 'engine' | 'harnesses' | 'plugins'
}

/** The settings of the app (`docs/architecture.md`, "Tools", "Settings"). */
export interface Settings {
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
}

export const DEFAULT_SETTINGS = {
  stopEngineWhenIdle: false,
  previewTabs: true,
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
 * of it (`docs/architecture.md`, "Tools", "Settings"). Only the terminal
 * profile has layers.
 */
export interface SettingsLayer {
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
  chooseWorktreeRoot?: () => Promise<string | null>
  read: () => Promise<Settings>
  /** Keeps new settings, and gives them back. Rejects with the reason. */
  write: (settings: Settings) => Promise<Settings>
}
