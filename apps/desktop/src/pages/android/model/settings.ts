import { z } from 'zod'
import { createStore, type ColorTheme } from '@/shared/lib'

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
  const settings = createStore<Readonly<AndroidSettings>>(
    fields.catch(defaults).parse(storage.read()),
  )

  return {
    snapshot: settings.get,
    subscribe: settings.subscribe,
    update(patch: Partial<AndroidSettings>) {
      const current = settings.get()
      const keys = Object.keys(patch) as (keyof AndroidSettings)[]
      if (keys.every((key) => patch[key] === current[key])) return
      const next = { ...current, ...patch }
      storage.write(next, current)
      settings.set(next)
    },
    reset() {
      storage.clear()
      settings.set(defaults)
    },
  }
}
