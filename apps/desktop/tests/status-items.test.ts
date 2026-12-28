import { describe, expect, it, vi } from 'vitest'
import {
  statusItems,
  type StatusEntry,
  type StatusFacts,
} from '../src/pages/workbench/model/status-items.ts'

const none: StatusFacts = { windowZoom: 0, resetWindowZoom: () => {} }
const ids = (items: readonly (StatusEntry | { id: string })[]) =>
  items.map((item) => item.id)

describe('the items of the status bar', () => {
  it('shows nothing for a window with no engine list, workspace list, code, zoom or update', () => {
    expect(statusItems(none)).toEqual({ start: [], end: [] })
  })

  it('draws the engine of this computer, a remote engine, and a remote engine to update', () => {
    const reveal = vi.fn()
    const engine = {
      name: 'Build box',
      version: '0.20.0',
      remote: false,
      serverUpdate: false,
      reveal,
    }
    const [local] = statusItems({ ...none, engine }).start as StatusEntry[]
    expect(local).toMatchObject({
      id: 'engine',
      label: 'Build box',
      icon: 'local-engine',
      description: 'Engine v0.20.0',
    })
    local?.onClick?.()
    expect(reveal).toHaveBeenCalled()
    const [remote] = statusItems({
      ...none,
      engine: { ...engine, remote: true, terminalVersion: '0.19.0' },
    }).start as StatusEntry[]
    // An earlier engine that runs the terminal of the active tab names its release.
    expect(remote).toMatchObject({
      label: 'Build box · v0.19.0',
      icon: 'remote-engine',
      description: 'Engine v0.19.0',
    })
    const [old] = statusItems({
      ...none,
      engine: { ...engine, remote: true, serverUpdate: true },
    }).start as StatusEntry[]
    expect(old?.icon).toBe('server-update')
    expect(old?.description?.split('\n')[0]).toBe('Engine v0.20.0')
  })

  it('names the project of the workspace, or none', () => {
    const reveal = vi.fn()
    const [empty] = statusItems({ ...none, workspace: { reveal } })
      .start as StatusEntry[]
    expect(empty).toMatchObject({
      id: 'workspace',
      label: 'No workspace',
      icon: 'workspace',
      description: 'Reveal workspace in Workspaces',
    })
    const [named] = statusItems({
      ...none,
      workspace: { project: 'vvorkflow', reveal },
    }).start as StatusEntry[]
    expect(named?.label).toBe('vvorkflow')
  })

  it('keeps the order of the bar around the items of the app', () => {
    const app = { start: [{ id: 'app-start' }], end: [{ id: 'app-end' }] }
    const { start, end } = statusItems(
      {
        engine: {
          name: 'Local',
          remote: false,
          serverUpdate: false,
          reveal: () => {},
        },
        workspace: { reveal: () => {} },
        language: { path: 'a.ts', choose: () => {} },
        windowZoom: 1,
        resetWindowZoom: () => {},
        terminalZoom: { fontSize: 16, reset: () => {} },
        update: { version: '0.21.0', install: () => {} },
      },
      app,
    )
    expect(ids(start)).toEqual(['engine', 'workspace', 'app-start'])
    expect(ids(end)).toEqual([
      'language',
      'app-end',
      'window-zoom',
      'terminal-zoom',
      'update',
    ])
  })

  it('tells the language of the file, the chosen one first', () => {
    const choose = vi.fn()
    const [automatic] = statusItems({
      ...none,
      language: { path: 'src/a.ts', choose },
    }).end as StatusEntry[]
    expect(automatic).toMatchObject({
      id: 'language',
      label: 'TypeScript',
      description: 'Change language mode',
    })
    automatic?.onClick?.()
    expect(choose).toHaveBeenCalled()
    const [chosen] = statusItems({
      ...none,
      language: { path: 'src/a.ts', override: 'Rust', choose },
    }).end as StatusEntry[]
    expect(chosen?.label).toBe('Rust')
  })

  it('tells the zoom of the windows and of the terminal, each with its reset', () => {
    const resetWindowZoom = vi.fn()
    const reset = vi.fn()
    const items = statusItems({
      windowZoom: 2,
      resetWindowZoom,
      terminalZoom: { fontSize: 18, reset },
    }).end as StatusEntry[]
    expect(items.map(({ label }) => label)).toEqual(['144%', '18px'])
    expect(items[0]?.description).toMatch(/^Window zoom\. /)
    items[0]?.onClick?.()
    items[1]?.onClick?.()
    expect(resetWindowZoom).toHaveBeenCalled()
    expect(reset).toHaveBeenCalled()
  })

  it('offers the update of the app, and tells a failed install', () => {
    const install = vi.fn()
    const [ready] = statusItems({
      ...none,
      update: { version: '0.21.0', install },
    }).end as StatusEntry[]
    expect(ready).toMatchObject({
      id: 'update',
      label: 'Update to 0.21.0',
      icon: 'update',
      description: 'Install it, and start the app again',
    })
    ready?.onClick?.()
    expect(install).toHaveBeenCalled()
    const [failed] = statusItems({
      ...none,
      update: { version: '0.21.0', problem: 'No network', install },
    }).end as StatusEntry[]
    expect(failed).toMatchObject({
      label: 'Update failed',
      description: 'No network',
    })
  })
})
