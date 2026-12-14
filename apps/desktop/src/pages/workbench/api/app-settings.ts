import { open } from '@tauri-apps/plugin-dialog'
import type { SettingsSource } from '../model/settings'
import { readSettings, writeSettings } from '@/shared/api'

/** The settings of the app, which the app core keeps in its config folder. */
export const appSettings: SettingsSource = {
  chooseWorktreeRoot: () =>
    open({
      directory: true,
      multiple: false,
      title: 'Choose local worktree folder',
    }),
  read: readSettings,
  write: writeSettings,
}
