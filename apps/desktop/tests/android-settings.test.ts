import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createAndroidSettingsStore,
  DEFAULT_ANDROID_SETTINGS,
} from '../src/pages/android/model/settings'
import { resolveColorScheme } from '../src/shared/lib/color-scheme'

function phone(saved: unknown) {
  const storage = { read: () => saved, write: vi.fn(), clear: vi.fn() }
  return { ...createAndroidSettingsStore(storage), storage }
}

describe('settings of the phone', () => {
  it('defaults to the system theme, the original sizes, wrapping and automatic checks', () => {
    expect(phone(null).snapshot()).toEqual({
      colorTheme: 'system',
      terminalZoom: 0,
      textZoom: 0,
      editorWordWrap: true,
      autoCheckUpdates: true,
    })
    for (const scheme of ['light', 'dark'] as const) {
      expect(resolveColorScheme('system', scheme)).toBe(scheme)
      expect(resolveColorScheme('light', scheme)).toBe('light')
      expect(resolveColorScheme('dark', scheme)).toBe('dark')
    }
  })

  it('checks fields separately and ignores unknown settings', () => {
    expect(
      phone({
        colorTheme: 'blue',
        terminalZoom: -1,
        textZoom: 1.5,
        editorWordWrap: false,
        autoCheckUpdates: 'false',
        editorTabSize: 4,
      }).snapshot(),
    ).toEqual({
      ...DEFAULT_ANDROID_SETTINGS,
      terminalZoom: -1,
      editorWordWrap: false,
    })
  })

  it('keeps a stable snapshot and publishes a whole update or reset once', () => {
    const { subscribe, snapshot, update, reset, storage } = phone({
      colorTheme: 'light',
    })
    const observed = vi.fn(snapshot)
    const stop = subscribe(observed)
    const before = snapshot()
    update({ colorTheme: 'light' })
    expect(snapshot()).toBe(before)
    expect(storage.write).not.toHaveBeenCalled()
    update({ colorTheme: 'dark', textZoom: 3 })
    expect(before.colorTheme).toBe('light')
    expect(storage.write).toHaveBeenCalledWith(snapshot(), before)
    expect(observed).toHaveBeenCalledOnce()
    expect(observed).toHaveReturnedWith(snapshot())
    reset()
    expect(storage.clear).toHaveBeenCalledOnce()
    expect(observed).toHaveLastReturnedWith(DEFAULT_ANDROID_SETTINGS)
    stop()
    update({ editorWordWrap: false })
    expect(observed).toHaveBeenCalledTimes(2)
  })
})

describe('WebView preferences', () => {
  const key = 'vvorkflow.android.settings'
  const terminal = 'vvorkflow.terminal.zoom'
  const text = 'vvorkflow.text.zoom'

  async function start() {
    vi.resetModules()
    return (await import('../src/pages/android/api/settings-storage'))
      .androidSettings
  }

  function storage() {
    const items = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value),
      removeItem: (key: string) => items.delete(key),
    })
    return items
  }

  afterEach(() => vi.unstubAllGlobals())

  it('reads the two original zooms even when the preferences are corrupt', async () => {
    const items = storage()
    items.set(terminal, '3')
    items.set(text, '-2')
    items.set(key, '{')
    const settings = await start()
    expect(settings.snapshot()).toEqual({
      ...DEFAULT_ANDROID_SETTINGS,
      terminalZoom: 3,
      textZoom: -2,
    })
    settings.update({ editorWordWrap: false })
    expect(items.get(terminal)).toBe('3')
    expect(items.get(text)).toBe('-2')
  })

  it('persists only phone choices across starts and clears exactly the three keys', async () => {
    const items = storage()
    items.set('vvorkflow.update-notice.dismissed', 'release v0.20.0')
    items.set('unrelated', 'keep')
    const saved = new Map(items)
    const choices = {
      colorTheme: 'dark',
      autoCheckUpdates: false,
      editorWordWrap: false,
    } as const
    const first = await start()
    first.update({ ...choices, terminalZoom: -2, textZoom: 5 })
    expect(JSON.parse(items.get(key)!)).toEqual(choices)
    const second = await start()
    expect(second.snapshot()).toEqual(first.snapshot())
    second.reset()
    expect(items).toEqual(saved)
    expect((await start()).snapshot()).toEqual(DEFAULT_ANDROID_SETTINGS)
  })

  it('works for the current session even when the WebView refuses storage', async () => {
    vi.stubGlobal('localStorage', undefined)
    const settings = await start()
    expect(settings.snapshot()).toEqual(DEFAULT_ANDROID_SETTINGS)
    settings.update({ colorTheme: 'light', autoCheckUpdates: false })
    expect(settings.snapshot()).toMatchObject({
      colorTheme: 'light',
      autoCheckUpdates: false,
    })
    settings.reset()
    expect(settings.snapshot()).toEqual(DEFAULT_ANDROID_SETTINGS)
  })
})
