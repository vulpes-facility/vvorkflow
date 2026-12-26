import { createAndroidSettingsStore } from '../model/settings'

const preferences = 'vvorkflow.android.settings'
// Keep the zoom keys of earlier versions. Zero means there is no saved zoom.
const terminal = 'vvorkflow.terminal.zoom'
const text = 'vvorkflow.text.zoom'

/** If the WebView denies storage, the running app still keeps its choices. */
function local<T>(action: () => T) {
  try {
    return action()
  } catch {
    return undefined
  }
}

function saveZoom(key: string, steps: number) {
  if (steps === 0) localStorage.removeItem(key)
  else localStorage.setItem(key, String(steps))
}

export const androidSettings = createAndroidSettingsStore({
  read() {
    const saved: unknown = local(() =>
      JSON.parse(localStorage.getItem(preferences) ?? '{}'),
    )
    return {
      ...(saved && typeof saved === 'object' ? saved : {}),
      terminalZoom: local(() => Number(localStorage.getItem(terminal))),
      textZoom: local(() => Number(localStorage.getItem(text))),
    }
  },
  write(next, previous) {
    const { terminalZoom, textZoom, ...choices } = next
    if (terminalZoom !== previous.terminalZoom)
      local(() => saveZoom(terminal, terminalZoom))
    if (textZoom !== previous.textZoom) local(() => saveZoom(text, textZoom))
    if (
      choices.colorTheme !== previous.colorTheme ||
      choices.editorWordWrap !== previous.editorWordWrap ||
      choices.autoCheckUpdates !== previous.autoCheckUpdates
    )
      local(() => localStorage.setItem(preferences, JSON.stringify(choices)))
  },
  clear() {
    for (const key of [preferences, terminal, text])
      local(() => localStorage.removeItem(key))
  },
})
