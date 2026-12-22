import { describe, expect, it } from 'vitest'
import {
  bindings,
  chord,
  commandOf,
  conflict,
  keysOf,
  normalize,
  recordable,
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
    '{': 'BracketLeft',
    '}': 'BracketRight',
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
    for (const [id, { keys }] of Object.entries(bindings))
      for (const platform of platforms)
        expect(keysOf(id, platform)[0], `${platform} ${id}`).toBe(keys?.[0])
  })

  it('runs each command by each of its keys, and a key of macOS only on macOS', () => {
    for (const platform of platforms)
      for (const id of Object.keys(bindings))
        for (const key of keysOf(id, platform))
          expect(
            commandOf(chord(press(key, platform), platform)!, platform),
            `${platform} ${key}`,
          ).toBe(id)
    const brace = chord(press('ctrl+shift+}', 'windows'), 'windows')
    expect(brace).toBe('mod+shift+}')
    expect(commandOf(brace!, 'windows')).toBeUndefined()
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
    // Control+Tab, Control+PageDown, and Command+} (Command+Shift+] on a
    // US layout).
    expect(keys('next-tab', 'macos')).toEqual([
      'ctrl+Tab',
      'ctrl+PageDown',
      'mod+shift+}',
    ])
    expect(keys('previous-tab', 'macos')).toEqual([
      'ctrl+shift+Tab',
      'ctrl+PageUp',
      'mod+shift+{',
    ])
    // A terminal gives these keys to the workbench.
    for (const platform of platforms)
      for (const id of ['next-tab', 'previous-tab'])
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
    expect(conflict('go-back', 'mod+shift+}', {}, 'macos')).toBe('Next tab')
    expect(conflict('go-back', 'mod+shift+}', {}, 'windows')).toBeUndefined()
  })

  it('records only Ctrl or Command with a letter, a digit or the comma', () => {
    expect(recordable('mod+shift+l')).toBe(true)
    expect(recordable('mod+1')).toBe(true)
    expect(recordable('mod+,')).toBe(true)
    expect(recordable('mod+Tab')).toBe(false)
    expect(recordable('mod+shift+}')).toBe(false)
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
