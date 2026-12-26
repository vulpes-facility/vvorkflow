import { getVersion } from '@tauri-apps/api/app'
import { invoke } from '@tauri-apps/api/core'
import { releaseTag } from '../model/version-notice'

/** Reserve the width of this build's version until the app core answers. */
export { version as buildVersion } from '../../../../src-tauri/tauri.conf.json'

/** The version of this app, from the package info of the app core. */
export function appVersion() {
  return getVersion()
}

/** The tag of a release that is newer than this app, or null. */
export async function checkRelease() {
  return releaseTag.parse(await invoke<unknown>('check_release'))
}
/** Opens the page of the release with this tag, or the list of releases. */
export function openReleasePage(tag?: string) {
  return invoke<void>('open_release_page', { tag })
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
