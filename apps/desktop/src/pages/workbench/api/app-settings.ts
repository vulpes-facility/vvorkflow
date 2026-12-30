import type { SettingsSource } from '../model/settings'
import { onWindowEvent, readSettings, writeSettings } from '@/shared/api'

/** The settings of the app, which the app core keeps in its config folder. */
export const appSettings: SettingsSource = {
  read: readSettings,
  write: writeSettings,
  subscribe: (changed) => onWindowEvent('settings-changed', () => changed()),
}
