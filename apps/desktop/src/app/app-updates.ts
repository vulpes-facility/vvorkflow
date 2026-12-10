import type { UpdateSource } from '@/pages/workbench'
import { checkUpdate, installUpdate } from '@/shared/api'

/** The updates of the app, from GitHub Releases through the app core. */
export const appUpdates: UpdateSource = {
  check: checkUpdate,
  install: installUpdate,
}
