import { describe, expect, it } from 'vitest'
import {
  bindings,
  chord,
  commandOf,
  conflict,
  keysOf,
  normalize,
  recordable,
  shortcutOf,
  systemKeys,
} from '../src/pages/workbench/model/shortcuts.ts'
import { terminalKeyTarget } from '../src/pages/workbench/model/terminal-keys.ts'

// The one table of the keys of the workbench and the editor
// (docs/architecture/workbench.md, "Commands and input").

const platforms = ['macos', 'windows', 'linux'] as const

/**
 * The keydown of a key of the table, such as `mod+shift+b`, on a platform,
 * with a US layout.
 */
function press(
  key: string,
  platform: (typeof platforms)[number],
  altGraph = false,
) {
  const parts = key.split('+')
  const letter = parts.pop() ?? ''
  const mac = platform === 'macos'
  const positions: Record<string, string> = {
    '[': 'BracketLeft',
    ']': 'BracketRight',
  }
  return {
    key: letter,
    code:
      positions[letter] ??
      (letter.length > 1 ? letter : 'Key' + letter.toUpperCase()),
    metaKey: mac && (parts.includes('mod') || parts.includes('cmd')),
    ctrlKey: parts.includes('ctrl') || (!mac && parts.includes('mod')),
    altKey: parts.includes('alt'),
    shiftKey: parts.includes('shift'),
    getModifierState: (name: string) => altGraph && name === 'AltGraph',
  }
}

describe('the table of the keys', () => {
  it('gives no key to two commands, or to a command and the system, on any platform', () => {
    for (const platform of platforms) {
      const keys = [
        ...Object.keys(bindings).flatMap((id) => keysOf(id, platform)),
        ...systemKeys,
      ].map((key) => normalize(key, platform))
      const twice = keys.filter((key, index) => keys.indexOf(key) !== index)
      expect(twice, platform).toEqual([])
    }
  })

  it('shows for each command a first key that each platform has', () => {
    for (const [id, { keys, platformKeys }] of Object.entries(bindings))
      for (const platform of platforms)
        expect(keysOf(id, platform)[0], `${platform} ${id}`).toBe(
          (platformKeys?.[platform === 'windows' ? 'other' : platform] ??
            platformKeys?.other ??
            keys)?.[0],
        )
  })

  it('takes the keys of a system from a command whose keys differ by system', () => {
    const table = bindings as Record<string, object>
    table['platform-test'] = {
      name: 'Test',
      platformKeys: { macos: ['cmd+alt+f'], other: ['ctrl+h'] },
    }
    try {
      expect(keysOf('platform-test', 'macos')).toEqual(['cmd+alt+f'])
      expect(keysOf('platform-test', 'windows')).toEqual(['ctrl+h'])
      expect(shortcutOf('platform-test', 'linux')).toBe('ctrl+h')
      expect(
        shortcutOf('platform-test', 'linux', { 'platform-test': 'mod+j' }),
      ).toBe('mod+j')
    } finally {
      delete table['platform-test']
    }
  })

  it('keeps Command+H for the system on macOS only, so Ctrl+H is Replace elsewhere', () => {
    expect(conflict('go-back', 'cmd+h', {}, 'macos')).toBe('a built-in command')
    expect(conflict('go-back', 'mod+alt+h', {}, 'macos')).toBe(
      'a built-in command',
    )
    expect(conflict('go-back', 'mod+ctrl+f', {}, 'macos')).toBe(
      'a built-in command',
    )
    expect(conflict('go-back', 'mod+alt+h', {}, 'windows')).toBeUndefined()
    expect(conflict('go-back', 'ctrl+h', {}, 'windows')).toBe('Replace')
    expect(conflict('go-back', 'ctrl+h', {}, 'macos')).toBeUndefined()
  })

  it('runs each command by each of its keys, and a key of macOS only on macOS', () => {
    for (const platform of platforms)
      for (const id of Object.keys(bindings))
        for (const key of keysOf(id, platform))
          expect(
            commandOf(chord(press(key, platform), platform)!, platform),
            `${platform} ${key}`,
          ).toBe(id)
    const bracket = chord(press('ctrl+shift+]', 'windows'), 'windows')
    expect(bracket).toBe('mod+shift+]')
    expect(commandOf(bracket!, 'windows')).toBeUndefined()
  })

  it.each([
    ['Control', { ctrlKey: true }],
    ['Shift', { ctrlKey: true, shiftKey: true }],
    ['Alt', { ctrlKey: true, altKey: true }],
    ['Meta', { metaKey: true }],
    ['Dead', { ctrlKey: true }],
    ['Unidentified', { ctrlKey: true }],
    ['Process', { ctrlKey: true }],
    ['Enter', { ctrlKey: true }],
    ['F13', { ctrlKey: true }],
  ])(
    'gives no key for %s, a name that the table does not use',
    (key, modifiers) => {
      for (const platform of platforms) {
        const event = {
          key,
          code: '',
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
          ...modifiers,
        }
        // Command is a modifier of macOS only.
        if (event.metaKey && platform !== 'macos') continue
        expect(chord(event, platform), platform).toBeUndefined()
      }
    },
  )

  it.each(['Tab', 'PageUp', 'PageDown'])(
    'gives a key for %s, a name that the table uses',
    (key) => {
      for (const platform of platforms)
        expect(
          chord({ ...press('ctrl+' + key, platform), code: '' }, platform),
          platform,
        ).toBe(normalize('ctrl+' + key, platform))
    },
  )

  it('uses the named code of an unidentified tab key in the terminal and the workbench', () => {
    // Ctrl+Shift+Tab in WebKitGTK with the terminal input in focus.
    const event = {
      key: 'Unidentified',
      code: 'Tab',
      ctrlKey: true,
      shiftKey: true,
      metaKey: false,
      altKey: false,
      keyCode: 9,
    }
    for (const platform of platforms) {
      expect(terminalKeyTarget(event, platform)).toBe('workbench')
      expect(commandOf(chord(event, platform) ?? '', platform)).toBe(
        'previous-tab',
      )
      for (const code of ['PageUp', 'PageDown']) {
        const page = { ...event, code, shiftKey: false }
        expect(chord(page, platform)).toBe(normalize('ctrl+' + code, platform))
      }
      for (const change of [
        { code: 'Enter' },
        { key: 'Dead' },
        { key: 'Process' },
        { isComposing: true },
        { keyCode: 229 },
        { getModifierState: () => true },
      ])
        expect(chord({ ...event, ...change }, platform)).toBeUndefined()
    }
  })

  it('moves between the tabs by the keys of the terminals of each system', () => {
    const keys = (id: string, platform: (typeof platforms)[number]) =>
      keysOf(id, platform).map((key) => normalize(key, platform))
    for (const platform of ['windows', 'linux'] as const) {
      expect(keys('next-tab', platform), platform).toEqual([
        'mod+Tab',
        'mod+PageDown',
      ])
      expect(keys('previous-tab', platform), platform).toEqual([
        'mod+shift+Tab',
        'mod+PageUp',
      ])
    }
    // Control+Tab, Control+PageDown, and Command+Shift+], whose key is `]`
    // in WKWebView.
    expect(keys('next-tab', 'macos')).toEqual([
      'ctrl+Tab',
      'ctrl+PageDown',
      'mod+shift+]',
    ])
    expect(keys('previous-tab', 'macos')).toEqual([
      'ctrl+shift+Tab',
      'ctrl+PageUp',
      'mod+shift+[',
    ])
    // Move tab left and Move tab right have the keys of VS Code and the
    // browsers on each system.
    for (const platform of platforms) {
      expect(keys('move-tab-left', platform), platform).toEqual([
        normalize('ctrl+shift+PageUp', platform),
      ])
      expect(keys('move-tab-right', platform), platform).toEqual([
        normalize('ctrl+shift+PageDown', platform),
      ])
    }
    // A terminal gives these keys to the workbench.
    for (const platform of platforms)
      for (const id of [
        'next-tab',
        'previous-tab',
        'move-tab-left',
        'move-tab-right',
      ])
        for (const key of keysOf(id, platform))
          expect(
            terminalKeyTarget(press(key, platform), platform),
            `${platform} ${key}`,
          ).toBe('workbench')
  })

  it('takes the place of each key of a command by the key that the user sets', () => {
    const changes = { 'next-tab': 'mod+j' }
    expect(keysOf('next-tab', 'windows', changes)).toEqual(['mod+j'])
    expect(commandOf('mod+j', 'windows', changes)).toBe('next-tab')
    expect(commandOf('mod+Tab', 'windows', changes)).toBeUndefined()
    // Each key of the table stays reserved, so a reset always works.
    expect(conflict('go-back', 'ctrl+PageDown', changes, 'windows')).toBe(
      'Next tab',
    )
    expect(conflict('go-back', 'mod+shift+]', {}, 'macos')).toBe('Next tab')
    expect(conflict('go-back', 'mod+shift+]', {}, 'windows')).toBeUndefined()
  })

  it('records only Ctrl or Command with a letter, a digit or the comma', () => {
    expect(recordable('mod+shift+l')).toBe(true)
    expect(recordable('mod+1')).toBe(true)
    expect(recordable('mod+,')).toBe(true)
    expect(recordable('mod+Tab')).toBe(false)
    expect(recordable('mod+shift+]')).toBe(false)
    // Alt alone only for a command of the editor.
    expect(recordable('alt+w')).toBe(false)
    expect(recordable('alt+shift+w')).toBe(false)
    expect(recordable('alt+w', true)).toBe(true)
    expect(recordable('alt+Tab', true)).toBe(false)
  })

  it('takes Alt alone with a letter, a digit or the comma only for a command of the editor', () => {
    for (const platform of platforms) {
      expect(chord(press('alt+z', platform), platform), platform).toBe('alt+z')
      expect(chord(press('alt+shift+3', platform), platform)).toBe(
        'alt+shift+3',
      )
      expect(commandOf('alt+z', platform), platform).toBe('toggle-word-wrap')
      // Alt with a named key or another character is no key.
      for (const key of ['alt+Tab', 'alt+PageDown', 'alt+]'])
        expect(chord(press(key, platform), platform), key).toBeUndefined()
      // A key of Alt alone that the user set for a command of the window
      // runs nothing.
      expect(
        commandOf('alt+j', platform, { 'new-terminal': 'alt+j' }),
      ).toBeUndefined()
      expect(commandOf('alt+j', platform, { replace: 'alt+j' })).toBe('replace')
    }
    // Option makes text on macOS: Option+Z gives Ω, whose position is Z.
    expect(chord({ ...press('alt+z', 'macos'), key: 'Ω' }, 'macos')).toBe(
      'alt+z',
    )
    // Each key of Alt alone in the table is a key of a command of the editor.
    for (const platform of platforms)
      for (const [id, spec] of Object.entries(bindings))
        for (const key of keysOf(id, platform))
          if (key.startsWith('alt+')) expect(spec.editor, id).toBe(true)
  })

  it('gives Replace the key of VS Code on each system, and Go forward the pair of Go back', () => {
    expect(shortcutOf('replace', 'macos')).toBe('cmd+alt+f')
    expect(shortcutOf('replace', 'windows')).toBe('ctrl+h')
    expect(shortcutOf('replace', 'linux')).toBe('ctrl+h')
    expect(commandOf('mod+h', 'windows')).toBe('replace')
    expect(commandOf('mod+alt+f', 'macos')).toBe('replace')
    for (const platform of platforms) {
      expect(shortcutOf('go-forward', platform)).toBe('ctrl+alt+f')
      expect(
        commandOf(normalize('ctrl+alt+f', platform), platform),
        platform,
      ).toBe('go-forward')
    }
  })

  it('gives the line history a key of the workbench, which a terminal keeps for no program', () => {
    const key = bindings['line-history']?.keys?.[0]
    expect(key).toBeDefined()
    for (const platform of platforms) {
      const event = press(key!, platform)
      expect(chord(event, platform), platform).toBe(normalize(key!, platform))
      expect(terminalKeyTarget(event, platform), platform).toBe('workbench')
      expect(conflict('go-back', key!, {}, platform), platform).toBe(
        'Show the line history',
      )
    }
  })

  it('takes AltGr for text, never for a shortcut', () => {
    // On Windows AltGr comes as Ctrl+Alt; on Linux it can come with Ctrl.
    for (const platform of ['windows', 'linux'] as const) {
      expect(chord(press('ctrl+alt+b', platform, true), platform)).toBe(
        undefined,
      )
      expect(chord(press('mod+shift+b', platform, true), platform)).toBe(
        undefined,
      )
      // The same keys without AltGr are shortcuts.
      expect(chord(press('ctrl+alt+b', platform), platform)).toBe('mod+alt+b')
    }
    expect(chord(press('mod+alt+b', 'macos', true), 'macos')).toBe(undefined)
    expect(chord(press('mod+alt+b', 'macos'), 'macos')).toBe('mod+alt+b')
  })
})

describe('Clear terminal', () => {
  it('has a terminal shortcut on macOS and Windows only', () => {
    expect(bindings['terminal-clear']?.terminal).toBe(true)
    expect(keysOf('terminal-clear', 'linux')).toEqual([])
    for (const [platform, key] of [
      ['macos', 'cmd+k'],
      ['windows', 'ctrl+shift+k'],
    ] as const) {
      expect(shortcutOf('terminal-clear', platform)).toBe(key)
      const event = press(key, platform)
      expect(terminalKeyTarget(event, platform)).toBe('workbench')
      expect(commandOf(normalize(key, platform), platform)).toBe(
        'terminal-clear',
      )
    }
  })
})
