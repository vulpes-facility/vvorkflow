/** The color theme of the app: the theme of the system, or one of its own. */
export type ColorTheme = 'system' | 'light' | 'dark'

/** The settings of the app (`docs/architecture.md`, "Tools", "Settings"). */
export interface Settings {
  colorTheme: ColorTheme
  /** Whether the terminals keep a text for screen readers. */
  terminalScreenReader: boolean
  /**
   * The name of the profile of a new terminal, or `null` for the default
   * profile of the engine.
   */
  terminalProfile: string | null
}

export const DEFAULT_SETTINGS: Settings = {
  colorTheme: 'system',
  terminalScreenReader: false,
  terminalProfile: null,
}

/** Where the settings stay, such as the app core. */
export interface SettingsSource {
  read: () => Promise<Settings>
  /** Keeps new settings, and gives them back. Rejects with the reason. */
  write: (settings: Settings) => Promise<Settings>
}
