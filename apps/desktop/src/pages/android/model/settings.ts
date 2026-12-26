import { z } from 'zod'
import type { ColorTheme } from '@/shared/lib'

/** Only preferences of this phone. Zoom counts one-pixel steps from the theme. */
export interface AndroidSettings {
  colorTheme: ColorTheme
  terminalZoom: number
  textZoom: number
  editorWordWrap: boolean
  autoCheckUpdates: boolean
}

export const DEFAULT_ANDROID_SETTINGS: Readonly<AndroidSettings> = {
  colorTheme: 'system',
  terminalZoom: 0,
  textZoom: 0,
  editorWordWrap: true,
  autoCheckUpdates: true,
}

const defaults = DEFAULT_ANDROID_SETTINGS

/** A missing or invalid field leaves the other choices intact. */
const fields = z.object({
  colorTheme: z.enum(['system', 'light', 'dark']).catch(defaults.colorTheme),
  terminalZoom: z.int().catch(defaults.terminalZoom),
  textZoom: z.int().catch(defaults.textZoom),
  editorWordWrap: z.boolean().catch(defaults.editorWordWrap),
  autoCheckUpdates: z.boolean().catch(defaults.autoCheckUpdates),
})

export interface AndroidSettingsStorage {
  read(): unknown
  write(settings: AndroidSettings, previous: AndroidSettings): void
  clear(): void
}

export function createAndroidSettingsStore(storage: AndroidSettingsStorage) {
  let current = fields.catch(defaults).parse(storage.read())
  const listeners = new Set<() => void>()

  function publish(settings: AndroidSettings) {
    current = settings
    for (const listener of listeners) listener()
  }

  return {
    snapshot: (): Readonly<AndroidSettings> => current,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    update(patch: Partial<AndroidSettings>) {
      const keys = Object.keys(patch) as (keyof AndroidSettings)[]
      if (keys.every((key) => patch[key] === current[key])) return
      const next = { ...current, ...patch }
      storage.write(next, current)
      publish(next)
    },
    reset() {
      storage.clear()
      publish(defaults)
    },
  }
}
