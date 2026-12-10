// A sample browser for the stories: no page shows, and each call goes to
// `window.browserCalls`. It never goes into `src/`.
import type { BrowserSource } from '../src/pages/workbench'

declare global {
  interface Window {
    /** The calls of the browser of the story, in their order. */
    browserCalls?: string[]
  }
}

/** The URL of an address, with the refusal of the app core for another scheme. */
function urlOf(address: string): string {
  const text = address.trim()
  if (!text.includes('://')) return `https://${text}/`
  if (!/^https?:\/\//.test(text))
    throw new Error(
      `The browser does not open the scheme ${text.split(':')[0]}.`,
    )
  return text
}

/** A browser whose pages tell their address after a moment. */
export function sampleBrowser(): BrowserSource {
  const listeners = new Set<(id: string, url: string) => void>()
  const record = (call: string) => {
    window.browserCalls = [...(window.browserCalls ?? []), call]
  }
  const tell = (id: string, url: string) =>
    setTimeout(() => listeners.forEach((listener) => listener(id, url)), 50)
  return {
    open: (id, address, bounds) => {
      const url = urlOf(address)
      record(`open ${url} ${bounds.width > 0 && bounds.height > 0}`)
      tell(id, url)
      return Promise.resolve()
    },
    place: (_id, _bounds, visible) => {
      record(`place ${visible}`)
      return Promise.resolve()
    },
    navigate: (id, address) => {
      const url = urlOf(address)
      record(`navigate ${url}`)
      tell(id, url)
      return Promise.resolve(url)
    },
    history: (_id, step) => {
      record(step)
      return Promise.resolve()
    },
    close: () => {
      record('close')
      return Promise.resolve()
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
