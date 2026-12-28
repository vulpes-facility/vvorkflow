import { getVersion } from '@tauri-apps/api/app'
import { z } from 'zod'
import { command } from '@/shared/api'
import { releaseTag } from '../model/version-notice'

/** Reserve the width of this build's version until the app core answers. */
export { version as buildVersion } from '../../../../src-tauri/tauri.conf.json'

/** The version of this app, from the package info of the app core. */
export function appVersion() {
  return getVersion()
}

/** The tag of a release that is newer than this app, or null. */
export function checkRelease() {
  return command('check_release', {}, releaseTag)
}
/** Opens the page of the release with this tag, or the list of releases. */
export async function openReleasePage(tag?: string) {
  await command('open_release_page', { tag }, z.unknown())
}

// The WebView keeps the dismissed notice between starts of the app.
const dismissal = 'vvorkflow.update-notice.dismissed'
export function dismissedNotice() {
  try {
    return localStorage.getItem(dismissal) ?? undefined
  } catch {
    return undefined
  }
}
export function dismissNotice(key: string) {
  try {
    localStorage.setItem(dismissal, key)
  } catch {
    // Without storage, the notice comes back at the next start.
  }
}
