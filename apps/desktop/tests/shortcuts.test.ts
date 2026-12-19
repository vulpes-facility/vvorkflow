import { describe, expect, it } from 'vitest'
import {
  bindings,
  chord,
  conflict,
  normalize,
  systemKeys,
} from '../src/pages/workbench/model/shortcuts.ts'
import { terminalKeyTarget } from '../src/pages/workbench/model/terminal-keys.ts'

// The one table of the keys of the workbench and the editor
// (docs/architecture/workbench.md, "Commands and input").

const platforms = ['macos', 'windows', 'linux'] as const

/** The keydown of a key of the table, such as `mod+shift+b`, on a platform. */
function press(
  key: string,
  platform: (typeof platforms)[number],
  altGraph = false,
) {
  const parts = key.split('+')
  const letter = parts.pop() ?? ''
  const mac = platform === 'macos'
  return {
    key: letter,
    code: 'Key' + letter.toUpperCase(),
    metaKey: mac && parts.includes('mod'),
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
        ...Object.values(bindings).flatMap(({ key }) => (key ? [key] : [])),
        ...systemKeys,
      ].map((key) => normalize(key, platform))
      const twice = keys.filter((key, index) => keys.indexOf(key) !== index)
      expect(twice, platform).toEqual([])
    }
  })

  it('gives the line history a key of the workbench, which a terminal keeps for no program', () => {
    const key = bindings['line-history']?.key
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
