import { describe, expect, it } from 'vitest'
import {
  menusFor,
  type CommandEntry,
} from '../src/pages/workbench/model/menus.ts'
import { shortcutGroups } from '../src/pages/workbench/model/shortcut-groups.ts'

const entries: CommandEntry[] = [
  {
    id: 'new-window',
    name: 'New window',
    shortcut: 'mod+shift+n',
    run: () => {},
  },
  {
    id: 'new-text-file',
    name: 'New text file',
    shortcut: 'mod+n',
    run: () => {},
  },
  { id: 'new-project', name: 'New project…', run: () => {} },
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
      'Help',
    ])
    expect(labels('windows')).toEqual(['File', 'Edit', 'View', 'Help'])
    expect(commandIds('macos', 'File')).toEqual([
      'new-window',
      'new-text-file',
      'new-project',
      'save',
      'close-window',
    ])
    expect(commandIds('windows', 'File')).toEqual([
      'new-window',
      'new-text-file',
      'new-project',
      'save',
      'settings',
      'exit',
    ])
  })

  it('end Help with About vvorkflow after a separator on Windows and Linux, and keep the About panel of macOS', () => {
    const withHelp: CommandEntry[] = [
      ...entries,
      { id: 'keyboard-shortcuts', name: 'Keyboard shortcuts', run: () => {} },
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
      ).toEqual([
        'Keyboard shortcuts',
        'Check for updates',
        'separator',
        'About vvorkflow',
      ])
    }
    const mac = menusFor('macos', withHelp)
    expect(mac.at(-1)).toEqual({
      label: 'Help',
      items: [
        {
          kind: 'command',
          id: 'keyboard-shortcuts',
          name: 'Keyboard shortcuts',
          enabled: true,
        },
      ],
    })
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

describe('the shortcut reference of the window', () => {
  const commands: CommandEntry[] = [
    ...entries.filter(({ id }) => id !== 'close-window' && id !== 'settings'),
    { id: 'close-window', name: 'Close window', shortcut: 'mod+shift+w' },
    { id: 'settings', name: 'Settings', shortcut: 'mod+,' },
    { id: 'switch-workspace', name: 'Switch workspace', shortcut: 'mod+k' },
    { id: 'command-palette', name: 'Command palette', shortcut: 'mod+shift+p' },
    { id: 'quick-open', name: 'Quick Open', shortcut: 'mod+p' },
    { id: 'other', name: 'Another command', shortcut: 'ctrl+alt+x' },
    { id: 'close-all-tabs', name: 'Close all tabs', shortcut: 'mod+k mod+w' },
    { id: 'copy-path', name: 'Copy path', shortcut: 'mod+k p' },
    { id: 'recent', name: 'Project', shortcut: 'mod+t', menuOnly: true },
  ]

  it('follows the menu order, lists a disabled binding once and keeps non-menu commands', () => {
    const groups = shortcutGroups('macos', commands, '')
    expect(groups.map(({ label }) => label)).toEqual([
      'vvorkflow',
      'File',
      'Edit',
      'View',
      'Window',
      'Other commands',
      'Pointer gestures',
    ])
    const names = (label: string) =>
      groups
        .find((group) => group.label === label)
        ?.items.map(({ name }) => name)
    // New project has no key, so the reference does not list it.
    expect(names('File')).toEqual([
      'New window',
      'New text file',
      'Quick Open',
      'Switch workspace',
      'Save',
      'Close window',
    ])
    expect(names('Other commands')).toEqual([
      'Another command',
      'Close all tabs',
      'Copy path',
    ])
    expect(names('Window')).toEqual(['Minimize'])
    expect(shortcutGroups('windows', commands, 'file set')[0]?.items).toEqual([
      { name: 'Settings', shortcut: 'mod+,', spoken: 'Control + Comma' },
    ])
  })

  it('includes only the native bindings of the macOS menus', () => {
    for (const [keys, group, name] of [
      ['⌘H', 'vvorkflow', 'Hide vvorkflow'],
      ['⌥⌘H', 'vvorkflow', 'Hide others'],
      ['⌘Q', 'vvorkflow', 'Quit vvorkflow'],
      ['⌘M', 'Window', 'Minimize'],
      ['⌃⌘F', 'View', 'Enter full screen'],
    ] as const) {
      const matches = shortcutGroups('macos', commands, keys)
      expect(matches).toMatchObject([{ label: group, items: [{ name }] }])
      for (const platform of ['windows', 'linux'] as const)
        expect(shortcutGroups(platform, commands, name)).toEqual([])
    }
  })

  it('uses the Edit bindings of the platform and keeps Control distinct from Command', () => {
    expect(
      shortcutGroups('windows', commands, 'redo')[0]?.items[0]?.spoken,
    ).toBe('Control + Y')
    expect(shortcutGroups('linux', commands, 'redo')[0]?.items[0]?.spoken).toBe(
      'Control + Shift + Z',
    )
    expect(shortcutGroups('macos', commands, 'redo')[0]?.items[0]?.spoken).toBe(
      'Shift + Command + Z',
    )
    expect(shortcutGroups('macos', commands, '⌃⌥X')[0]?.items[0]?.spoken).toBe(
      'Control + Option + X',
    )
  })

  it('shows, speaks and finds the presses of a chord one after the other', () => {
    expect(shortcutGroups('windows', commands, 'close all')[0]?.items).toEqual([
      {
        name: 'Close all tabs',
        shortcut: 'mod+k mod+w',
        spoken: 'Control + K, then Control + W',
      },
    ])
    expect(shortcutGroups('macos', commands, 'copy path')[0]?.items).toEqual([
      { name: 'Copy path', shortcut: 'mod+k p', spoken: 'Command + K, then P' },
    ])
    for (const [platform, input] of [
      ['windows', 'Ctrl+K Ctrl+W'],
      ['linux', 'ctrl+k ctrl+w'],
      ['macos', '⌘K ⌘W'],
    ] as const)
      expect(
        shortcutGroups(platform, commands, input).flatMap(({ items }) =>
          items.map(({ name }) => name),
        ),
        `${platform} ${input}`,
      ).toEqual(['Close all tabs'])
    // A pointer gesture with words is one press.
    const drag = shortcutGroups('windows', commands, 'drag')[0]?.items[0]
    expect(drag?.spoken).toBe('Drag a tab')
  })

  it('distinguishes key combinations including punctuation from words of a command', () => {
    for (const [platform, input, expected] of [
      ['windows', 'Ctrl+P', 'Quick Open'],
      ['linux', 'Control + Shift + P', 'Command palette'],
      ['macos', '⌘P', 'Quick Open'],
      ['macos', '⌘,', 'Settings'],
      ['macos', 'cmd+shift+p', 'Command palette'],
      ['macos', '⇧⌘P', 'Command palette'],
      [
        'macos',
        'term mou rep',
        'Open the terminal link menu when a program requests mouse reports',
      ],
    ] as const) {
      const groups = shortcutGroups(platform, commands, input)
      expect(
        groups.flatMap(({ items }) => items.map(({ name }) => name)),
      ).toEqual([expected])
    }
  })
})
