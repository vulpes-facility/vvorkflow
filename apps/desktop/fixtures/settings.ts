import { sampleAccess } from './access.js'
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
    access: sampleAccess(),
    read: () => Promise.resolve(current),
    write: (next) => {
      current = next
      window.keptSettings = next
      return Promise.resolve(next)
    },
  }
}
