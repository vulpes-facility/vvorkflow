import { describe, expect, it } from 'vitest'
import { terminalKeyTarget } from '../src/pages/workbench/model/terminal-keys.ts'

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

describe('terminalKeyTarget', () => {
  it('gives the Ctrl keys to the program on Windows and Linux', () => {
    expect(terminalKeyTarget(key('w', { ctrlKey: true }), false)).toBe(
      'terminal',
    )
    expect(terminalKeyTarget(key('b', { ctrlKey: true }), false)).toBe(
      'terminal',
    )
    expect(terminalKeyTarget(key('Tab'), false)).toBe('terminal')
    expect(terminalKeyTarget(key('Escape'), false)).toBe('terminal')
  })

  it('gives the Ctrl+Shift letters to the workbench, and copies on Ctrl+Shift+C', () => {
    const shifted = { ctrlKey: true, shiftKey: true }
    expect(terminalKeyTarget(key('F', shifted), false)).toBe('workbench')
    expect(terminalKeyTarget(key('C', shifted), false)).toBe('copy')
    expect(
      terminalKeyTarget(key('F', { ...shifted, altKey: true }), false),
    ).toBe('terminal')
    // A program needs Ctrl+Shift with a symbol, such as the undo of readline.
    for (const symbol of ['_', '^', '+', ' ', '?']) {
      expect(terminalKeyTarget(key(symbol, shifted), false)).toBe('terminal')
    }
  })

  it('gives the Command keys to the workbench on macOS, and the Ctrl keys to the program', () => {
    expect(terminalKeyTarget(key('w', { metaKey: true }), true)).toBe(
      'workbench',
    )
    expect(terminalKeyTarget(key('w', { ctrlKey: true }), true)).toBe(
      'terminal',
    )
  })

  it('gives the function keys to the program, which uses them, as Midnight Commander does', () => {
    for (const mac of [true, false]) {
      for (const name of ['F1', 'F6', 'F10']) {
        expect(terminalKeyTarget(key(name), mac)).toBe('terminal')
        expect(terminalKeyTarget(key(name, { shiftKey: true }), mac)).toBe(
          'terminal',
        )
      }
    }
  })

  it('gives the shortcut of the Explorer to the workbench, which is the way out of a terminal', () => {
    expect(
      terminalKeyTarget(key('E', { metaKey: true, shiftKey: true }), true),
    ).toBe('workbench')
    expect(
      terminalKeyTarget(key('E', { ctrlKey: true, shiftKey: true }), false),
    ).toBe('workbench')
  })
})
