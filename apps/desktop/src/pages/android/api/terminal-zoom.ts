// The WebView keeps the zoom of the terminals between starts of the app, as
// one setting of this device (docs/architecture/android.md, "Terminals and
// recovery"): the steps of one pixel from the default font size.
const zoomKey = 'vvorkflow.terminal.zoom'

/** The saved zoom of the terminals, or 0 when this device has none. */
export function savedTerminalZoom() {
  try {
    const steps = Number(localStorage.getItem(zoomKey) ?? 0)
    return Number.isInteger(steps) ? steps : 0
  } catch {
    return 0
  }
}

/** Saves the zoom of the terminals; 0 removes it. */
export function saveTerminalZoom(steps: number) {
  try {
    if (steps === 0) localStorage.removeItem(zoomKey)
    else localStorage.setItem(zoomKey, String(steps))
  } catch {
    // Without storage, the terminals start at the default size again.
  }
}
