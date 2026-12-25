import { useSyncExternalStore } from 'react'
import { readPixelToken } from '@/shared/lib'

/**
 * The media query of a window narrower than a common phone, from the
 * `--vv-phone-min-w` token (docs/architecture/android.md, "Text size"):
 * the top bar of the editor then keeps fewer actions, so that the name of
 * the file stays readable. A `max-width` just under the token, because an
 * Android System WebView before 104 has no range syntax of Media Queries 4.
 */
function narrowQuery() {
  return `(max-width: ${readPixelToken('--vv-phone-min-w', 360) - 0.02}px)`
}

function subscribe(onChange: () => void) {
  const media = window.matchMedia(narrowQuery())
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}

/** Whether the window is narrower than a common phone. */
export function useNarrowPhone() {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(narrowQuery()).matches,
    () => false,
  )
}
