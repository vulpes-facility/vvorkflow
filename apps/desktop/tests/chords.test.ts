import { describe, expect, it } from 'vitest'
import { formatShortcut } from '../src/shared/lib/index.ts'
import { chordStep } from '../src/pages/workbench/model/chords.ts'
import {
  chord,
  commandOf,
  startsChord,
} from '../src/pages/workbench/model/shortcuts.ts'
import { terminalKeyTarget } from '../src/pages/workbench/model/terminal-keys.ts'
import { keyRuns } from '../src/pages/workbench/model/use-workbench-commands.ts'

// The chords of the window, as in VS Code: two presses, such as Ctrl+K
// Ctrl+O (docs/architecture/workbench.md, "Commands and input").

const platforms = ['macos', 'windows', 'linux'] as const
type Platform = (typeof platforms)[number]

/** A keydown of a US layout, with `mod` as Command on macOS. */
function press(
  key: string,
  platform: Platform,
  extra: { repeat?: boolean; isComposing?: boolean } = {},
) {
  const parts = key.split('+')
  const letter = parts.pop() ?? ''
  const mac = platform === 'macos'
  return {
    key: letter,
    code: letter.length > 1 ? letter : 'Key' + letter.toUpperCase(),
    metaKey: mac && parts.includes('mod'),
    ctrlKey: parts.includes('ctrl') || (!mac && parts.includes('mod')),
    altKey: parts.includes('alt'),
    shiftKey: parts.includes('shift'),
    ...extra,
  }
}

/** An element with the focus in a terminal. */
const terminal = {
  closest: (selectors: string) =>
    selectors.includes('[data-terminal]') ? {} : null,
} as unknown as Element

/**
 * The step of a keydown, with the commands of the table, from the target:
 * by default, the body, with no editor and no terminal.
 */
const step = (
  key: string,
  platform: Platform,
  waiting?: string,
  extra = {},
  target: Element | null = null,
) =>
  chordStep(
    press(key, platform, extra),
    platform,
    waiting,
    (each) => {
      const id = commandOf(each, platform)
      return id !== undefined && keyRuns(id, target)
    },
    (each) => startsChord(each, platform),
  )

describe('a chord', () => {
  it('waits after its first press, and runs the command of its second press', () => {
    for (const platform of platforms) {
      expect(step('mod+k', platform), platform).toEqual({
        kind: 'wait',
        first: 'mod+k',
      })
      for (const [second, id] of [
        ['mod+w', 'close-all-tabs'],
        ['p', 'copy-path'],
        ['r', 'reveal-in-os'],
        ['Enter', 'keep-tab-open'],
      ] as const) {
        const next = step(second, platform, 'mod+k')
        expect(next.kind, `${platform} ${second}`).toBe('key')
        expect(
          next.kind === 'key' && commandOf(next.key, platform),
          `${platform} ${second}`,
        ).toBe(id)
      }
    }
    // Open folder is Ctrl+K Ctrl+O on Windows and Linux, and Command+O on
    // macOS, as in VS Code.
    for (const platform of ['windows', 'linux'] as const)
      expect(commandOf('mod+k mod+o', platform)).toBe('open-folder')
    expect(commandOf('mod+k mod+o', 'macos')).toBeUndefined()
    expect(commandOf('mod+o', 'macos')).toBe('open-folder')
  })

  it('waits through a modifier and a repeat of its first press', () => {
    for (const platform of platforms) {
      expect(step('Control', platform, 'mod+k')).toEqual({
        kind: 'hold',
        take: false,
      })
      expect(step('Shift', platform, 'mod+k')).toEqual({
        kind: 'hold',
        take: false,
      })
      expect(step('mod+k', platform, 'mod+k', { repeat: true })).toEqual({
        kind: 'hold',
        take: true,
      })
      // A held first press starts no chord again.
      expect(step('mod+k', platform, undefined, { repeat: true })).toEqual({
        kind: 'pass',
      })
    }
  })

  it('ends with no command on Escape, on a key of no chord, and on a composition', () => {
    for (const platform of platforms) {
      expect(step('Escape', platform, 'mod+k')).toEqual({
        kind: 'cancel',
        take: true,
      })
      // A key that ends no chord is taken, and runs nothing.
      const other = step('x', platform, 'mod+k')
      expect(other).toEqual({ kind: 'key', key: 'mod+k x' })
      expect(commandOf('mod+k x', platform)).toBeUndefined()
      expect(step('Process', platform, 'mod+k')).toEqual({
        kind: 'cancel',
        take: true,
      })
      // The IME keeps its key.
      expect(step('a', platform, 'mod+k', { isComposing: true })).toEqual({
        kind: 'cancel',
        take: false,
      })
    }
  })

  it('leaves a key of no command and no chord to its target', () => {
    for (const platform of platforms) {
      expect(step('mod+j', platform)).toEqual({ kind: 'pass' })
      expect(step('p', platform)).toEqual({ kind: 'pass' })
    }
  })

  it('runs the key of the terminal only first, as Command+K clears a terminal on macOS', () => {
    expect(step('mod+k', 'macos', undefined, {}, terminal)).toEqual({
      kind: 'key',
      key: 'mod+k',
    })
    expect(commandOf('mod+k', 'macos')).toBe('terminal-clear')
    // Elsewhere Command+K starts a chord.
    expect(step('mod+k', 'macos')).toEqual({ kind: 'wait', first: 'mod+k' })
    // Ctrl+K in a terminal on Windows and Linux never reaches the window:
    // the terminal gives it to its program.
    for (const platform of ['windows', 'linux'] as const)
      expect(terminalKeyTarget(press('mod+k', platform), platform)).toBe(
        'terminal',
      )
  })

  it('shows its presses with a space between them', () => {
    expect(formatShortcut('mod+k mod+o', 'windows')).toBe('Ctrl+K Ctrl+O')
    expect(formatShortcut('mod+k p', 'linux')).toBe('Ctrl+K P')
    expect(formatShortcut('mod+k Enter', 'macos')).toBe('⌘K Enter')
    expect(formatShortcut('mod+k mod+w', 'macos')).toBe('⌘K ⌘W')
    expect(formatShortcut('mod+shift+t', 'windows')).toBe('Ctrl+Shift+T')
  })
})

describe('the keys of VS Code in a terminal', () => {
  it('give each Ctrl key without Shift and each Alt key to the program on Windows and Linux', () => {
    for (const platform of ['windows', 'linux'] as const)
      for (const key of [
        'ctrl+k',
        'ctrl+r',
        'ctrl+o',
        'ctrl+\\',
        'ctrl+1',
        'ctrl+9',
        'alt+ArrowLeft',
        'alt+ArrowRight',
      ])
        expect(
          terminalKeyTarget(press(key, platform), platform),
          `${platform} ${key}`,
        ).toBe('terminal')
  })

  it('give Ctrl+Shift with a letter, a digit or the backquote to the workbench on Windows and Linux', () => {
    for (const platform of ['windows', 'linux'] as const) {
      for (const [key, id] of [
        ['ctrl+shift+t', 'reopen-closed-tab'],
        ['ctrl+shift+1', 'focus-group-1'],
        ['ctrl+shift+~', 'new-terminal'],
      ] as const) {
        const event = press(key, platform)
        expect(terminalKeyTarget(event, platform), key).toBe('workbench')
        expect(commandOf(chord(event, platform)!, platform), key).toBe(id)
      }
      // The ` of another layout at the backquote, such as ¬ of a UK layout,
      // goes to the workbench, runs no command, and goes on to the program.
      const uk = { ...press('ctrl+shift+¬', platform), code: 'Backquote' }
      expect(terminalKeyTarget(uk, platform)).toBe('workbench')
      expect(chord(uk, platform)).toBeUndefined()
    }
  })

  it('give each Command key to the workbench and each Control key to the program on macOS', () => {
    for (const key of ['mod+k', 'mod+1', 'mod+\\', 'mod+shift+t'])
      expect(terminalKeyTarget(press(key, 'macos'), 'macos'), key).toBe(
        'workbench',
      )
    for (const key of ['ctrl+r', 'ctrl+-'])
      expect(terminalKeyTarget(press(key, 'macos'), 'macos'), key).toBe(
        'terminal',
      )
  })
})
