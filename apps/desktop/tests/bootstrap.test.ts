import { QueryClient } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { seedDesktop } from '../src/app/bootstrap'
import type { Bootstrap } from '../src/shared/api'
import { readBootstrap } from '../src/shared/api/engine'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }))

const initial: Bootstrap = {
  settings: {
    colorTheme: 'dark',
    terminalProfile: null,
    externalTerminal: null,
    terminalScreenReader: false,
  },
  engines: {
    current: 'remote',
    engines: [{ id: 'remote', name: 'PC', address: 'example' }],
  },
  layout: { view: 'workspaces', sideBarOpen: true },
  status: 'ready',
  display: { version: { epoch: 'one', revision: 0 }, entries: [] },
  overlays: [],
}

function page() {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) })
  const toggle = vi.fn()
  const root = { classList: { toggle } } as unknown as HTMLElement
  const layout = { setState: vi.fn() }
  const cache = new QueryClient()
  return { toggle, root, layout, cache }
}

afterEach(() => vi.unstubAllGlobals())

it('seeds one desktop response before the first observers', async () => {
  const { root, layout, toggle, cache } = page()
  invoke.mockResolvedValueOnce(initial)
  await seedDesktop(cache, root, readBootstrap, layout)
  expect(invoke).toHaveBeenCalledTimes(1)
  expect(invoke).toHaveBeenCalledWith('bootstrap', {
    changes: expect.anything(),
  })
  const { changes } = invoke.mock.calls[0][1]
  changes.onmessage('retired')
  expect(cache.getQueryData(['base-status'])).toBe('retired')
  expect(toggle).toHaveBeenCalledWith('dark', true)
  expect(layout.setState).toHaveBeenCalledWith(initial.layout)
  expect(cache.getQueryData(['engines'])).toEqual(initial.engines)
  expect(cache.getQueryData(['display'])).toEqual({
    display: initial.display,
    overlays: [],
  })
})

it('keeps settings when the engine fails and takes recovery over the earlier reply', async () => {
  const { root, layout, cache } = page()
  await seedDesktop(
    cache,
    root,
    async (changed) => {
      changed('ready')
      return { ...initial, status: 'unavailable', display: null }
    },
    layout,
  )
  expect(cache.getQueryData(['settings'])).toEqual(initial.settings)
  expect(cache.getQueryData(['display'])).toBeUndefined()
  expect(cache.getQueryData(['base-status'])).toBe('ready')
})

it('keeps the retirement notice if the bootstrap reply fails', async () => {
  const { root, layout, cache } = page()
  await seedDesktop(
    cache,
    root,
    async (changed) => {
      changed('retired')
      throw new Error('no answer')
    },
    layout,
  )
  expect(cache.getQueryData(['base-status'])).toBe('retired')
  expect(layout.setState).not.toHaveBeenCalled()
})
