// Sample settings for the stories. It never goes into `src/`.
import type { Settings, SettingsSource } from '../src/pages/workbench'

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
    write: (next) => {
      current = next
      window.keptSettings = next
      return Promise.resolve(next)
    },
  }
}

/** Two story windows share one saved grouping, as windows of the desktop share a settings file. */
export function pagerSettings(): SettingsSource {
  const source = sampleSettings()
  const key = 'sample.pagerGrouping'
  return {
    subscribe(changed) {
      const saved = (event: StorageEvent) => {
        if (event.key === key) changed()
      }
      window.addEventListener('storage', saved)
      return () => window.removeEventListener('storage', saved)
    },
    async read() {
      const value = localStorage.getItem(key)
      const settings = { ...(await source.read()) }
      if (value === 'workspace' || value === 'machine' || value === 'none')
        settings.pagerAgentGrouping = value
      return settings
    },
    async write(next) {
      localStorage.setItem(key, next.pagerAgentGrouping ?? 'workspace')
      return source.write(next)
    },
  }
}
