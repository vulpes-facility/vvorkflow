import { open } from '@tauri-apps/plugin-dialog'
import type { SettingsSource } from '../model/settings'
import { readSettings, writeSettings } from '@/shared/api'

/** Notify other windows only after a save. Keep settings and window state off the channel. */
export function sharedSettings(source: SettingsSource): SettingsSource {
  const changes = new BroadcastChannel('vvorkflow.settings')
  return {
    ...source,
    async write(next) {
      const kept = await source.write(next)
      changes.postMessage(null)
      return kept
    },
    subscribe(changed) {
      changes.addEventListener('message', changed)
      return () => changes.removeEventListener('message', changed)
    },
  }
}

/** The settings of the app, which the app core keeps in its config folder. */
export const appSettings = sharedSettings({
  chooseWorktreeRoot: () =>
    open({
      directory: true,
      multiple: false,
      title: 'Choose local worktree folder',
    }),
  read: readSettings,
  write: writeSettings,
})
