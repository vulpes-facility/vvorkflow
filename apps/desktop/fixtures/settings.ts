// Sample settings for the stories. It never goes into `src/`.
import {
  applySettingsPatch,
  type Settings,
  type SettingsSource,
} from '../src/pages/workbench'

declare global {
  interface Window {
    /** The settings that the story kept last. */
    keptSettings?: Settings
  }
}

/** Settings in memory, which the story keeps in `window.keptSettings`. */
export function sampleSettings(
  start: Settings = {
    colorTheme: 'system',
    terminalScreenReader: false,
    terminalProfile: null,
    externalTerminal: null,
  },
): SettingsSource {
  let current = start
  return {
    read: () => Promise.resolve(current),
    // The app core applies each change to the settings of now.
    write: (patch) => {
      current = applySettingsPatch(current, patch)
      window.keptSettings = current
      return Promise.resolve(current)
    },
  }
}

/** Two story windows share one saved grouping, as windows of the desktop share a settings file. */
export function pagerSettings(): SettingsSource {
  const source = sampleSettings()
  const key = 'sample.pagerGrouping'
  const read = async () => {
    const value = localStorage.getItem(key)
    const settings = { ...(await source.read()) }
    if (value === 'workspace' || value === 'machine' || value === 'none')
      settings.pagerAgentGrouping = value
    return settings
  }
  return {
    subscribe(changed) {
      const saved = (event: StorageEvent) => {
        if (event.key === key) changed()
      }
      window.addEventListener('storage', saved)
      return () => window.removeEventListener('storage', saved)
    },
    read,
    async write(patch) {
      await source.write(patch)
      if (patch.pagerAgentGrouping !== undefined)
        localStorage.setItem(key, patch.pagerAgentGrouping ?? 'workspace')
      return read()
    },
  }
}
