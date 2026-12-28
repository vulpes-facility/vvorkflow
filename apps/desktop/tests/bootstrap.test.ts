import { QueryClient } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { seedDesktop } from '../src/app/bootstrap'
import type { Bootstrap } from '../src/shared/api'
import {
  accessDisplay,
  engineDisplay,
  localInventory,
} from '../src/shared/api/display'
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

it('reads omitted settings and catalog separately without a second bootstrap', async () => {
  invoke
    .mockResolvedValueOnce({ layout: initial.layout, status: initial.status })
    .mockResolvedValueOnce(initial.settings)
    .mockResolvedValueOnce(initial.engines)
  const loaded = await readBootstrap(() => {})
  expect(loaded).toMatchObject({ ...initial, display: null, overlays: [] })
  expect(invoke.mock.calls.slice(-3).map(([name]) => name)).toEqual([
    'bootstrap',
    'read_settings',
    'list_engines',
  ])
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

const facts = { engineVersion: '1.0.0', buildLabel: 'build', protocol: 21 }
const access = { enabled: true, managed: true, peers: true }
const profiles = [{ name: 'sh', default: true }]
const programs = [{ command: 'claude', path: '/opt/claude' }]
const home = { files: ['~/.claude/CLAUDE.md'], plugins: [] }

async function warm(current: string | null) {
  const { root, layout, cache } = page()
  invoke.mockResolvedValueOnce({
    ...initial,
    engines: { ...initial.engines, current },
    display: {
      version: { epoch: 'one', revision: 6 },
      entries: [
        {
          engine: null,
          revision: 1,
          value: { kind: 'facts', data: { ...facts, buildLabel: 'local' } },
        },
        {
          engine: 'remote',
          revision: 2,
          value: { kind: 'facts', data: facts },
        },
        {
          engine: 'remote',
          revision: 3,
          value: { kind: 'profiles', data: profiles },
        },
        {
          engine: 'remote',
          revision: 4,
          value: { kind: 'reachability', data: 'offline' },
        },
        { engine: null, revision: 5, value: { kind: 'access', data: access } },
        {
          engine: null,
          revision: 6,
          value: { kind: 'inventory', data: { programs, ...home } },
        },
      ],
    },
  })
  await seedDesktop(cache, root, readBootstrap, layout)
  return cache
}

it('keeps the last remote facts separate from live answers and local inventory', async () => {
  const cache = await warm('remote')
  expect(engineDisplay(cache)).toEqual({
    facts,
    profiles,
    reachability: 'offline',
  })
  expect(engineDisplay(cache, null).facts?.buildLabel).toBe('local')
  expect(accessDisplay(cache)).toEqual(access)
  expect(localInventory(cache, 'local')).toEqual({})
  expect(cache.getQueryData(['display', 'inventory'])).toBeUndefined()
  for (const change of [
    { unavailableCredentials: ['remote'] },
    { engines: [] },
    { remoteEnabled: false },
  ]) {
    cache.setQueryData(['engines'], { ...initial.engines, ...change })
    expect(engineDisplay(cache)).toEqual({})
  }
})

it('shows local inventory before any live check without satisfying a live query', async () => {
  const cache = await warm(null)
  expect(localInventory(cache, 'local')).toEqual({ home, programs })
  expect(localInventory(cache, 'remote')).toEqual({})
  for (const key of [
    ['engine', 'hello', 0],
    ['terminal-profiles'],
    ['agent-programs', 'local'],
    ['agent-home', 'local'],
    ['local-access'],
  ])
    expect(cache.getQueryData(key)).toBeUndefined()
})
