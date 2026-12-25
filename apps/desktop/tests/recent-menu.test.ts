import { describe, expect, it } from 'vitest'
import { recentMenu } from '../src/pages/workbench/model/recent-menu.ts'
import type { WorkspaceGroup } from '../src/pages/workbench/model/workspace-list.ts'

const engineName = (engine: string | null) => engine ?? 'Local engine'
function group(engine: string | null, count: number): WorkspaceGroup {
  return {
    engine,
    current: engine === null,
    entries: Array.from({ length: count }, (_, i) => ({
      name: 'work' + i,
      key: '/secret/key' + i,
      path: '/work/' + i,
      file: false,
      terminals: 0,
    })),
  }
}

describe('recent workspaces in the File menu', () => {
  it('leaves out a local engine that does not run, and names the remote engine of its entries', () => {
    const stopped: WorkspaceGroup = {
      engine: null,
      current: false,
      stopped: true,
      entries: [],
    }
    const remote = { ...group('build', 2), current: true }
    const { items, choices } = recentMenu([stopped, remote], engineName)
    expect(items).toMatchObject([
      { id: 'recent-engine:0', name: 'build', enabled: false },
      { id: 'open-recent:0', name: 'work0', enabled: true },
      { id: 'open-recent:1', name: 'work1', enabled: true },
    ])
    expect(choices.map((choice) => choice.group)).toEqual([remote, remote])
  })

  it('uses flat names on one engine and identifies duplicate names by the parent', () => {
    const local = group(null, 3)
    Object.assign(local.entries[0]!, {
      name: 'same',
      path: '/left/same',
      window: 'this',
    })
    Object.assign(local.entries[1]!, {
      name: 'same',
      path: 'C:\\right\\same',
      window: 'other',
    })
    const { items, choices } = recentMenu([local], engineName)
    expect(items).toMatchObject([
      { id: 'open-recent:0', name: 'same — /left', enabled: false },
      { id: 'open-recent:1', name: 'same — C:\\right', enabled: true },
      { id: 'open-recent:2', name: 'work2', enabled: true },
    ])
    expect(choices[1]!.entry).toBe(local.entries[1])
    expect(JSON.stringify(items)).not.toContain('/secret')
  })
  it('reserves two slots per engine, skips empty groups and fills from the local list first', () => {
    const groups = [
      group(null, 12),
      group('empty', 0),
      group('build', 8),
      group('small', 1),
    ]
    const { items, choices } = recentMenu(groups, engineName)
    expect(choices.map((c) => c.group.engine)).toEqual([
      ...Array(7).fill(null),
      'build',
      'build',
      'small',
    ])
    expect(choices.map((c) => c.id)).toEqual(
      Array.from({ length: 10 }, (_, i) => 'open-recent:' + i),
    )
    expect(items.filter((i) => i.kind === 'separator')).toHaveLength(2)
    expect(
      items.filter((i) => i.kind === 'command' && !i.enabled),
    ).toMatchObject([
      { name: 'Local engine' },
      { name: 'build' },
      { name: 'small' },
    ])
    expect(choices[7]!.entry).toBe(groups[2]!.entries[0])
  })
  it('gives every engine a first slot before assigning seconds when ten slots cannot hold two each', () => {
    const groups = Array.from({ length: 6 }, (_, i) => group(String(i), 4))
    const { choices } = recentMenu(groups, engineName)
    expect(choices.map((c) => c.group.engine)).toEqual([
      '0',
      '0',
      '1',
      '1',
      '2',
      '2',
      '3',
      '3',
      '4',
      '5',
    ])
  })
})
