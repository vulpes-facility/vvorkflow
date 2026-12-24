import { describe, expect, it } from 'vitest'
import {
  controlCharacter,
  controlKey,
  terminalKeyTarget,
  windowsKeyboard,
} from '../src/pages/workbench/model/terminal-keys.ts'

const key = (
  key: string,
  modifiers: Partial<
    Record<'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey', boolean>
  > = {},
) => ({
  key,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...modifiers,
})

// The desktop page gives a terminal the keyboard modes of Windows Terminal
// for a session of an engine on Windows; the Android page gives them to none.
describe('the keyboard modes of a desktop terminal', () => {
  it.each([
    ['C:\\Users\\me\\repo', true],
    ['\\\\wsl.localhost\\Ubuntu\\home\\me', true],
    ['/home/me/repo', false],
    ['/Users/me/repo', false],
    [undefined, false],
  ])('takes the modes of Windows Terminal for %j: %s', (folder, modes) => {
    expect(windowsKeyboard(folder)).toBe(modes)
  })
})

describe('terminalKeyTarget', () => {
  it('gives the Ctrl keys to the program on Windows and Linux', () => {
    expect(terminalKeyTarget(key('w', { ctrlKey: true }), 'windows')).toBe(
      'terminal',
    )
    expect(terminalKeyTarget(key('b', { ctrlKey: true }), 'windows')).toBe(
      'terminal',
    )
    expect(terminalKeyTarget(key('Tab'), 'windows')).toBe('terminal')
    expect(terminalKeyTarget(key('Escape'), 'windows')).toBe('clear')
    expect(terminalKeyTarget(key('Escape'), 'linux')).toBe('terminal')
    expect(terminalKeyTarget(key('v', { ctrlKey: true }), 'linux')).toBe(
      'terminal',
    )
  })

  it('gives the Ctrl+Shift letters to the workbench, and copies on Ctrl+Shift+C', () => {
    const shifted = { ctrlKey: true, shiftKey: true }
    expect(terminalKeyTarget(key('E', shifted), 'windows')).toBe('workbench')
    expect(terminalKeyTarget(key('C', shifted), 'windows')).toBe('copy')
    expect(
      terminalKeyTarget(key('F', { ...shifted, altKey: true }), 'windows'),
    ).toBe('terminal')
    // A program needs Ctrl+Shift with a symbol, such as the undo of readline.
    for (const symbol of ['_', '^', ' ', '?']) {
      expect(terminalKeyTarget(key(symbol, shifted), 'windows')).toBe(
        'terminal',
      )
    }
    // Ctrl+Shift+= of a US layout gives +, a zoom key of the terminal.
    expect(terminalKeyTarget(key('+', shifted), 'windows')).toBe('workbench')
  })

  it('opens the find of the terminal on Ctrl+Shift+F on Windows and Linux, and gives Ctrl+F to the program', () => {
    const shifted = { ctrlKey: true, shiftKey: true }
    for (const platform of ['windows', 'linux'] as const) {
      expect(terminalKeyTarget(key('F', shifted), platform)).toBe('find')
      // Korean 2-set prints ㄹ on the position of F.
      expect(
        terminalKeyTarget({ ...key('ㄹ', shifted), code: 'KeyF' }, platform),
      ).toBe('find')
      expect(terminalKeyTarget(key('f', { ctrlKey: true }), platform)).toBe(
        'terminal',
      )
    }
    // On macOS, Command+F is the key of the window, and Ctrl stays with the
    // program.
    expect(terminalKeyTarget(key('F', shifted), 'macos')).toBe('terminal')
    expect(terminalKeyTarget(key('f', { metaKey: true }), 'macos')).toBe(
      'workbench',
    )
  })

  it('gives Ctrl+Shift with a digit to the workbench on Windows and Linux, by the position of the digit', () => {
    const shifted = { ctrlKey: true, shiftKey: true }
    for (const platform of ['windows', 'linux'] as const) {
      for (const digit of '123456789') {
        // US prints `!` on Shift+1, a French layout `1` on Shift+&.
        const press = { ...key('!', shifted), code: 'Digit' + digit }
        expect(terminalKeyTarget(press, platform), platform).toBe('workbench')
      }
      // Ctrl+1 to Ctrl+9 and Ctrl+Shift+0 stay with the program.
      expect(
        terminalKeyTarget(
          { ...key('1', { ctrlKey: true }), code: 'Digit1' },
          platform,
        ),
      ).toBe('terminal')
      expect(
        terminalKeyTarget({ ...key(')', shifted), code: 'Digit0' }, platform),
      ).toBe('terminal')
    }
  })

  it('gives the Command keys to the workbench on macOS, and the Ctrl keys to the program', () => {
    expect(terminalKeyTarget(key('w', { metaKey: true }), 'macos')).toBe(
      'workbench',
    )
    expect(terminalKeyTarget(key('w', { ctrlKey: true }), 'macos')).toBe(
      'terminal',
    )
  })

  it('gives Ctrl+Tab, Ctrl+PageUp and Ctrl+PageDown to the workbench on each system, as the terminals keep them for their tabs', () => {
    for (const platform of ['windows', 'macos', 'linux'] as const) {
      for (const name of ['Tab', 'PageUp', 'PageDown']) {
        for (const shiftKey of [false, true])
          expect(
            terminalKeyTarget(key(name, { ctrlKey: true, shiftKey }), platform),
            `${platform} ${name}`,
          ).toBe('workbench')
        // Without Ctrl, or with Alt, the keys go to the program.
        expect(terminalKeyTarget(key(name), platform), platform).toBe(
          'terminal',
        )
        expect(
          terminalKeyTarget(
            key(name, { ctrlKey: true, altKey: true }),
            platform,
          ),
          platform,
        ).toBe('terminal')
      }
      expect(
        terminalKeyTarget(key('Tab', { shiftKey: true }), platform),
        platform,
      ).toBe('terminal')
    }
  })

  it('gives the function keys to the program, which uses them, as Midnight Commander does', () => {
    for (const platform of ['windows', 'macos', 'linux'] as const) {
      for (const name of ['F1', 'F6', 'F10']) {
        expect(terminalKeyTarget(key(name), platform)).toBe('terminal')
        expect(terminalKeyTarget(key(name, { shiftKey: true }), platform)).toBe(
          'terminal',
        )
      }
    }
  })

  it('reserves Windows paste ahead of workbench shortcuts', () => {
    for (const shiftKey of [true, false]) {
      expect(
        terminalKeyTarget(key('v', { ctrlKey: true, shiftKey }), 'windows'),
      ).toBe('paste')
    }
    expect(
      terminalKeyTarget(key('Insert', { shiftKey: true }), 'windows'),
    ).toBe('paste')
    expect(terminalKeyTarget(key('v', { altKey: true }), 'windows')).toBe(
      'terminal',
    )
    expect(
      terminalKeyTarget(key('v', { ctrlKey: true, altKey: true }), 'windows'),
    ).toBe('terminal')
  })

  it('reserves Terminal and GNOME Terminal keys before workbench commands', () => {
    const cmd = { metaKey: true }
    expect(terminalKeyTarget(key('c', cmd), 'macos')).toBe('copy')
    expect(terminalKeyTarget(key('v', cmd), 'macos')).toBe('paste')
    expect(
      terminalKeyTarget(key('V', { ...cmd, shiftKey: true }), 'macos'),
    ).toBe('selection')
    const ctrl = { ctrlKey: true }
    const both = { ...ctrl, shiftKey: true }
    expect(terminalKeyTarget(key('C', both), 'linux')).toBe('copy')
    expect(terminalKeyTarget(key('V', both), 'linux')).toBe('clipboard')
    expect(terminalKeyTarget(key('Insert', ctrl), 'linux')).toBe('copy')
    expect(terminalKeyTarget(key('Insert', both), 'linux')).toBe('clipboard')
    expect(terminalKeyTarget(key('Insert', { shiftKey: true }), 'linux')).toBe(
      'selection',
    )
    for (const platform of ['macos', 'linux'] as const) {
      expect(terminalKeyTarget(key('c', ctrl), platform)).toBe('terminal')
      expect(terminalKeyTarget(key('v', ctrl), platform)).toBe('terminal')
      expect(
        terminalKeyTarget(key('v', { ...ctrl, altKey: true }), platform),
      ).toBe('terminal')
    }
  })

  it('keeps IME edits and layout characters out of shortcuts', () => {
    const paste = key('v', { ctrlKey: true, shiftKey: true })
    for (const platform of ['windows', 'macos', 'linux'] as const) {
      expect(terminalKeyTarget({ ...paste, isComposing: true }, platform)).toBe(
        'ime',
      )
      expect(terminalKeyTarget({ ...paste, keyCode: 229 }, platform)).toBe(
        'ime',
      )
    }
    const alt = key('v', { ctrlKey: true, altKey: true })
    expect(controlKey({ ...alt, code: 'KeyV' }, 'windows')).toBe('\x1b\x16')
    expect(
      controlKey(
        { ...alt, code: 'KeyV', getModifierState: () => true },
        'windows',
      ),
    ).toBeUndefined()
    expect(
      controlKey({ ...alt, code: 'KeyQ', key: '@' }, 'windows'),
    ).toBeUndefined()
    expect(
      controlKey({ ...alt, code: 'KeyQ', key: 'Dead' }, 'windows'),
    ).toBeUndefined()
  })

  it('gives the shortcut of the Explorer to the workbench, which is the way out of a terminal', () => {
    expect(
      terminalKeyTarget(key('E', { metaKey: true, shiftKey: true }), 'macos'),
    ).toBe('workbench')
    expect(
      terminalKeyTarget(key('E', { ctrlKey: true, shiftKey: true }), 'windows'),
    ).toBe('workbench')
  })
})

/** A keydown with no modifier, of a key and its position. */
const keyPress = (key: string, code: string) => ({
  key,
  code,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
})

describe('the control character of a character', () => {
  it('follows the VT220 keyboard, as Windows Terminal and VTE do', () => {
    const table: Record<string, string | undefined> = {
      '@': '\x00',
      a: '\x01',
      A: '\x01',
      z: '\x1a',
      '[': '\x1b',
      '\\': '\x1c',
      ']': '\x1d',
      '^': '\x1e',
      _: '\x1f',
      '`': '\x00',
      '~': '\x1e',
      ' ': '\x00',
      '/': '\x1f',
      '?': '\x7f',
      '2': '\x00',
      '3': '\x1b',
      '8': '\x7f',
      '1': undefined,
      '9': undefined,
      '0': undefined,
      '-': undefined,
      '=': undefined,
      ',': undefined,
      é: undefined,
      Enter: undefined,
    }
    for (const [character, control] of Object.entries(table))
      expect(controlCharacter(character), character).toBe(control)
  })

  it('sends a key of the number row with no control character as the character that the layout prints', () => {
    const digit = (key: string, code: string, modifiers = {}) =>
      controlKey(
        { ...keyPress(key, code), ctrlKey: true, ...modifiers },
        'linux',
      )
    expect(digit('1', 'Digit1')).toBe('1')
    expect(digit('9', 'Digit9')).toBe('9')
    // Windows Terminal and GNOME Terminal keep Ctrl+0 for their zoom.
    expect(digit('0', 'Digit0')).toBeUndefined()
    expect(digit('Unidentified', 'Digit1')).toBeUndefined()
    // Other keys with no control character go on to xterm.js and the window.
    expect(digit('-', 'Minus')).toBeUndefined()
    expect(digit('=', 'Equal')).toBeUndefined()
    expect(digit(',', 'Comma')).toBeUndefined()
  })
})
