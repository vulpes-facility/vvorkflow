// The WebView keeps the zoom of the views between starts of the app, as
// settings of this device (docs/architecture/android.md, "Text size"): the
// steps of one pixel from the default font size of each view.

/** The saved zooms: one for the terminals, one for the text of the files. */
export type ZoomKey = 'vvorkflow.terminal.zoom' | 'vvorkflow.text.zoom'

/** The saved zoom, or 0 when this device has none. */
export function savedZoom(key: ZoomKey) {
  try {
    const steps = Number(localStorage.getItem(key) ?? 0)
    return Number.isInteger(steps) ? steps : 0
  } catch {
    return 0
  }
}

/** Saves a zoom; 0 removes it. */
export function saveZoom(key: ZoomKey, steps: number) {
  try {
    if (steps === 0) localStorage.removeItem(key)
    else localStorage.setItem(key, String(steps))
  } catch {
    // Without storage, the views start at the default size again.
  }
}
