import type { SettingsSource } from '../model/settings'
import { readSettings, writeSettings } from '@/shared/api'

/** The settings of the app, which the app core keeps in its config folder. */
export const appSettings: SettingsSource = {
  read: readSettings,
  write: writeSettings,
}
