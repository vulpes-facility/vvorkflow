// Sample updates for the stories. It never goes into `src/`.
import type { UpdateSource } from '../src/pages/workbench'

declare global {
  interface Window {
    /** Whether the story installed its update. */
    updateInstalled?: boolean
  }
}

/** An update to a version, whose install goes to `window.updateInstalled`. */
export function sampleUpdates(version: string | null = '0.2.0'): UpdateSource {
  return {
    check: () => Promise.resolve(version),
    install: () => {
      window.updateInstalled = true
      return Promise.resolve()
    },
  }
}
