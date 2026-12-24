import { describe, expect, it } from 'vitest'
import {
  menusFor,
  type CommandEntry,
} from '../src/pages/workbench/model/menus.ts'

const entries: CommandEntry[] = [
  {
    id: 'new-window',
    name: 'New window',
    shortcut: 'mod+shift+n',
    run: () => {},
  },
  { id: 'new-project', name: 'New project…', shortcut: 'mod+n', run: () => {} },
  { id: 'save', name: 'Save', shortcut: 'mod+s' },
  { id: 'close-window', name: 'Close window', run: () => {} },
  { id: 'exit', name: 'Exit', run: () => {} },
  { id: 'settings', name: 'Settings', run: () => {} },
]

const labels = (platform: 'macos' | 'windows') =>
  menusFor(platform, entries).map(({ label }) => label)

const commandIds = (platform: 'macos' | 'windows', menu: string) =>
  menusFor(platform, entries)
    .find(({ label }) => label === menu)
    ?.items.flatMap((item) => (item.kind === 'command' ? [item.id] : []))

describe('the menus of the window', () => {
  it('follow the menu bar of each system', () => {
    expect(labels('macos')).toEqual([
      'vvorkflow',
      'File',
      'Edit',
      'View',
      'Window',
    ])
    expect(labels('windows')).toEqual(['File', 'Edit', 'View', 'Help'])
    expect(commandIds('macos', 'File')).toEqual([
      'new-window',
      'new-project',
      'save',
      'close-window',
    ])
    expect(commandIds('windows', 'File')).toEqual([
      'new-window',
      'new-project',
      'save',
      'settings',
      'exit',
    ])
  })

  it('end Help with About vvorkflow after a separator on Windows and Linux, and keep the About panel of macOS', () => {
    const withHelp: CommandEntry[] = [
      ...entries,
      { id: 'check-for-updates', name: 'Check for updates', run: () => {} },
      { id: 'about', name: 'About vvorkflow', run: () => {} },
    ]
    for (const platform of ['windows', 'linux'] as const) {
      const help = menusFor(platform, withHelp).find(
        ({ label }) => label === 'Help',
      )
      expect(
        help?.items.map((item) =>
          item.kind === 'command' ? item.name : item.kind,
        ),
      ).toEqual(['Check for updates', 'separator', 'About vvorkflow'])
    }
    const mac = menusFor('macos', withHelp)
    expect(mac[0].items[0]).toEqual({ kind: 'system', item: 'about' })
    expect(
      mac.flatMap(({ items }) =>
        items.filter((item) => item.kind === 'command' && item.id === 'about'),
      ),
    ).toEqual([])
  })

  it('disable a command that the window cannot do now, and keep its place', () => {
    const file = menusFor('windows', entries).find(
      ({ label }) => label === 'File',
    )
    const save = file?.items.find(
      (item) => item.kind === 'command' && item.id === 'save',
    )
    expect(save).toEqual({
      kind: 'command',
      id: 'save',
      name: 'Save',
      shortcut: 'mod+s',
      enabled: false,
    })
  })

  it('give the edit actions of the system, and the system items only to macOS', () => {
    const kinds = (platform: 'macos' | 'windows') =>
      new Set(
        menusFor(platform, entries).flatMap(({ items }) =>
          items.map((item) => item.kind),
        ),
      )
    expect(kinds('macos').has('system')).toBe(true)
    expect(kinds('windows').has('system')).toBe(false)
    expect(kinds('windows').has('edit')).toBe(true)
  })
})

describe('Open Recent', () => {
  const switcher = {
    id: 'switch-workspace',
    name: 'Switch workspace…',
    shortcut: 'mod+shift+o',
    run: () => {},
  }
  const open = { id: 'open-workspace', name: 'Open workspace…' }
  for (const platform of ['macos', 'windows', 'linux'] as const)
    it(`keeps More in an empty submenu just after Open workspace on ${platform}`, () => {
      const file = menusFor(platform, [open, switcher]).find(
        (menu) => menu.label === 'File',
      )!
      expect(file.items.slice(0, 2)).toMatchObject([
        { id: 'open-workspace' },
        {
          kind: 'submenu',
          id: 'open-recent',
          name: 'Open Recent',
          enabled: true,
          items: [
            { name: 'No recent workspaces', enabled: false },
            { kind: 'separator' },
            {
              id: switcher.id,
              name: 'More…',
              shortcut: switcher.shortcut,
              enabled: true,
            },
          ],
        },
      ])
      expect(
        file.items.some(
          (item) => item.kind === 'command' && item.id === switcher.id,
        ),
      ).toBe(false)
    })
  it('uses the shortcut and availability of Switch workspace', () => {
    const item = {
      kind: 'command' as const,
      id: 'open-recent:0',
      name: 'Notes',
      enabled: true,
    }
    const file = menusFor(
      'macos',
      [{ ...switcher, run: undefined, shortcut: 'mod+k' }],
      { 'open-recent': [item] },
    )[1]!
    expect(file.items[0]).toMatchObject({
      items: [
        item,
        { kind: 'separator' },
        { name: 'More…', shortcut: 'mod+k', enabled: false },
      ],
    })
  })
})
