import { Terminal } from '@xterm/xterm'
import { describe, expect, it, vi } from 'vitest'
import {
  holdKeyUps,
  KEY_UP_HOLD,
  keyboardParts,
  legacyKeys,
  windowsKeys,
} from '../src/shared/ui/terminal-keyboard.ts'

// The key rules of Windows Terminal in a terminal of a session on Windows
// (docs/architecture/terminals.md, "Keys on Windows"). They change private
// parts of xterm.js, so this test stops an upgrade that removes one of them.
// `e2e/terminal-keyboard-modes.spec.ts` checks the keys of each layout class
// in Chromium.

interface Evaluator {
  evaluateKeyDown(event: Partial<KeyboardEvent>): { key?: string }
  evaluateKeyUp(event: Partial<KeyboardEvent>): { key?: string } | undefined
}

function newTerminal(windows = true) {
  const terminal = new Terminal({ allowProposedApi: true })
  if (windows) expect(windowsKeys(terminal)).toBe(true)
  const keyboard = (
    terminal as unknown as { _core: { _keyboardService: Evaluator } }
  )._core._keyboardService
  return { terminal, keyboard }
}

const write = (terminal: Terminal, data: string) =>
  new Promise<void>((resolve) => terminal.write(data, resolve))

/** A keydown or keyup as Chromium on Windows gives it. */
const key = (
  key: string,
  code: string,
  keyCode: number,
  modifiers: Partial<KeyboardEvent> = {},
  locks: string[] = [],
): Partial<KeyboardEvent> => ({
  key,
  code,
  keyCode,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  getModifierState: (lock: string) => locks.includes(lock),
  ...modifiers,
})

const enter = key('Enter', 'Enter', 13)
const shiftEnter = key('Enter', 'Enter', 13, { shiftKey: true })

describe('the key rules of Windows Terminal', () => {
  it('finds the private parts of xterm.js', () => {
    expect(
      keyboardParts(new Terminal({ allowProposedApi: true })),
      'xterm.js has _core._keyboardService with useKitty, useWin32InputMode, and the win32 encoder',
    ).toBeDefined()
  })

  it('sends the Kitty keys while the program pushed flags, and records before and after', async () => {
    const { terminal, keyboard } = newTerminal()
    await write(terminal, '\x1b[?9001h')
    expect(keyboard.evaluateKeyDown(shiftEnter).key).toBe(
      '\x1b[13;28;13;1;16;1_',
    )
    await write(terminal, '\x1b[>1u')
    expect(keyboard.evaluateKeyDown(shiftEnter).key).toBe('\x1b[13;2u')
    // The keyup follows the same choice: no key without the flag 2.
    expect(keyboard.evaluateKeyUp(shiftEnter)?.key).toBeUndefined()
    expect(legacyKeys(terminal)).toBe(false)
    await write(terminal, '\x1b[<u')
    expect(keyboard.evaluateKeyUp(shiftEnter)?.key).toBe(
      '\x1b[13;28;13;0;16;1_',
    )
    terminal.dispose()
  })

  it('puts the key code of the layout and the scan code of the position in a record', async () => {
    const { terminal, keyboard } = newTerminal()
    await write(terminal, '\x1b[?9001h')
    // A on the position of Q (AZERTY), Z on the position of Y (German).
    expect(keyboard.evaluateKeyDown(key('a', 'KeyQ', 65)).key).toBe(
      '\x1b[65;16;97;1;0;1_',
    )
    expect(keyboard.evaluateKeyDown(key('z', 'KeyY', 90)).key).toBe(
      '\x1b[90;21;122;1;0;1_',
    )
    // A keyup with no key code takes the code of the position.
    expect(keyboard.evaluateKeyUp(key('', 'KeyG', 0))?.key).toBe(
      '\x1b[71;34;0;0;0;1_',
    )
    terminal.dispose()
  })

  it('takes the control character of Ctrl and a letter from the key code', async () => {
    const { terminal, keyboard } = newTerminal()
    await write(terminal, '\x1b[?9001h')
    const ctrl = { ctrlKey: true }
    expect(keyboard.evaluateKeyDown(key('ㄱ', 'KeyR', 82, ctrl)).key).toBe(
      '\x1b[82;19;18;1;8;1_',
    )
    expect(keyboard.evaluateKeyDown(key('c', 'KeyC', 67, ctrl)).key).toBe(
      '\x1b[67;46;3;1;8;1_',
    )
    terminal.dispose()
  })

  it('sends no record for the keyup of a key of an IME composition', async () => {
    const { terminal, keyboard } = newTerminal()
    await write(terminal, '\x1b[?9001h')
    expect(
      keyboard.evaluateKeyUp(key('ㅎ', 'KeyG', 71, { isComposing: true })),
    ).toBeUndefined()
    expect(keyboard.evaluateKeyUp(key('Process', 'KeyG', 229))).toBeUndefined()
    expect(keyboard.evaluateKeyUp(key('g', 'KeyG', 71))?.key).toBe(
      '\x1b[71;34;103;0;0;1_',
    )
    terminal.dispose()
  })

  it('gives the lock states, and the character with Caps Lock', async () => {
    const { terminal, keyboard } = newTerminal()
    await write(terminal, '\x1b[?9001h')
    expect(
      keyboard.evaluateKeyDown(
        key('A', 'KeyA', 65, {}, ['CapsLock', 'NumLock']),
      ).key,
    ).toBe('\x1b[65;30;65;1;160;1_')
    expect(
      keyboard.evaluateKeyDown(key('a', 'KeyA', 65, {}, ['ScrollLock'])).key,
    ).toBe('\x1b[65;30;97;1;64;1_')
    terminal.dispose()
  })

  it('takes only the Kitty keyboard protocol without a private part, and tells it once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const later = { options: { vtExtensions: { colorSchemeQuery: true } } }
    expect(windowsKeys(later)).toBe(false)
    expect(windowsKeys({ options: {} })).toBe(false)
    expect(later.options.vtExtensions).toEqual({
      colorSchemeQuery: true,
      kittyKeyboard: true,
    })
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('keeps the keys of a terminal without the modes', async () => {
    const { terminal, keyboard } = newTerminal(false)
    await write(terminal, '\x1b[?9001h\x1b[>1u')
    expect(keyboard.evaluateKeyDown(shiftEnter).key).toBe('\r')
    expect(keyboard.evaluateKeyDown(enter).key).toBe('\r')
    expect(legacyKeys(terminal)).toBe(true)
    terminal.dispose()
  })
})

describe('the key-up records of a session on Windows', () => {
  const down = '\x1b[65;30;97;1;0;1_'
  const up = '\x1b[65;30;97;0;0;1_'
  const shiftUp = '\x1b[16;42;0;0;0;1_'

  function sends() {
    const sent: [string, boolean][] = []
    const keys = holdKeyUps((data, binary) => sent.push([data, binary]))
    return { sent, keys }
  }

  it('sends a key-up with the next write, in its order', () => {
    const { sent, keys } = sends()
    keys.send(down, false)
    keys.send(up, false)
    keys.send(shiftUp, false)
    expect(sent).toEqual([[down, false]])
    keys.send('한', false)
    expect(sent).toEqual([
      [down, false],
      [up + shiftUp + '한', false],
    ])
  })

  it('sends a lone key-up after the hold, from the first one', () => {
    vi.useFakeTimers()
    const { sent, keys } = sends()
    keys.send(up, false)
    vi.advanceTimersByTime(KEY_UP_HOLD - 1)
    keys.send(shiftUp, false)
    expect(sent).toEqual([])
    vi.advanceTimersByTime(1)
    expect(sent).toEqual([[up + shiftUp, false]])
    vi.advanceTimersByTime(KEY_UP_HOLD)
    expect(sent).toHaveLength(1)
    vi.useRealTimers()
  })

  it('sends a held key-up before binary input, and drops it at the end', () => {
    vi.useFakeTimers()
    const { sent, keys } = sends()
    keys.send(up, false)
    keys.send('\x1b[M !!', true)
    expect(sent).toEqual([
      [up, false],
      ['\x1b[M !!', true],
    ])
    keys.send(up, false)
    keys.dispose()
    vi.advanceTimersByTime(KEY_UP_HOLD)
    expect(sent).toHaveLength(2)
    vi.useRealTimers()
  })
})
