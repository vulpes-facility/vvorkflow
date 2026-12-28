/**
 * The keys of a terminal of a session on Windows, as Windows Terminal 1.25
 * sends them (docs/architecture/terminals.md, "Keys on Windows").
 *
 * xterm.js 6.1 has both keyboard modes, but three of its rules differ from
 * Windows Terminal, and its public API cannot change them:
 *
 * 1. With both modes on, it sends win32 input records before the Kitty keys.
 *    ConPTY keeps the win32 input mode on, so a program that pushes Kitty
 *    flags never gets them. Windows Terminal sends the Kitty keys while the
 *    flags of the screen are not 0 (`HandleKey` in
 *    `src/terminal/input/terminalInput.cpp`), for the keydown and the keyup.
 * 2. Its record has the virtual-key code of the US position of the key.
 *    Windows Terminal sends the code of the active layout, which Chromium
 *    gives in `keyCode` on Windows: A is on the position of Q on AZERTY.
 * 3. Its control character of Ctrl and a letter comes from the character of
 *    the key, which is not a Latin letter on a layout such as Korean. Windows
 *    gives the control character of the letter of the virtual-key code. Its
 *    record also has no Caps Lock, Num Lock, and Scroll Lock states, which
 *    Windows gives (pull request 21044 of microsoft/terminal fixed the
 *    character with Caps Lock in Windows Terminal).
 * 4. It sends a record for the keyup of a key of an IME composition. The IME
 *    owns these keys (the keyboard rule, rule 1), and a write before the
 *    text of the IME makes that text wait for the answer of the write.
 *
 * The private parts of xterm.js that these rules change are in
 * `xterm-internals.ts`.
 */
import { keyModes, win32Records } from './xterm-internals'

/** The options of xterm.js that the keyboard modes need. */
interface KeyboardTerminal {
  options: { vtExtensions?: object }
}

/** The lock states of a win32 input record (`dwControlKeyState`). */
const LOCKS = [
  ['NumLock', 0x20],
  ['ScrollLock', 0x40],
  ['CapsLock', 0x80],
] as const

/** Key code 229 is a key of the IME (`VK_PROCESSKEY`), and 0 is unknown. */
const layoutKeyCode = (event: KeyboardEvent) =>
  event.keyCode && event.keyCode !== 229 ? event.keyCode : undefined

let warned = false

/**
 * Gives a terminal of a session on Windows the keyboard modes and the key
 * rules of Windows Terminal, once for each terminal. Without one of the
 * private parts, the terminal takes the Kitty keyboard protocol only, which
 * needs none of them, and sends no records: a record with the code of the US
 * position, or before the Kitty keys, would be wrong.
 *
 * @returns Whether the terminal sends win32 input records.
 */
export function windowsKeys(terminal: KeyboardTerminal): boolean {
  const records = win32Records(terminal)
  const vtExtensions = terminal.options.vtExtensions
  if (!records) {
    if (!warned)
      console.warn(
        'xterm.js has changed: the terminals of sessions on Windows send no win32 input records.',
      )
    warned = true
    terminal.options.vtExtensions = { ...vtExtensions, kittyKeyboard: true }
    return false
  }
  records.sendWhen((own, kitty) => !kitty && own())
  records.keyUpsWhen((event) => !event.isComposing && event.keyCode !== 229)
  records.fields({
    virtualKeyCode: (event, own) => layoutKeyCode(event) ?? own(),
    unicodeChar: (event, own) => {
      const code = records.virtualKeyCode(event)
      const letter = code >= 0x41 && code <= 0x5a
      return event.ctrlKey && !event.altKey && !event.metaKey && letter
        ? code - 0x40
        : own()
    },
    controlKeyState: (event, own) =>
      LOCKS.reduce(
        (flags, [lock, flag]) =>
          event.getModifierState?.(lock) ? flags | flag : flags,
        own(),
      ),
  })
  terminal.options.vtExtensions = {
    ...vtExtensions,
    win32InputMode: true,
    kittyKeyboard: true,
  }
  return true
}

/**
 * Whether the terminal sends the keys of a terminal without either keyboard
 * mode, which leaves some keys to the host, such as Ctrl+Shift and a letter.
 */
export function legacyKeys(terminal: object): boolean {
  const modes = keyModes(terminal)
  return !modes?.kitty && !modes?.records
}

/**
 * The most time in ms that a lone key-up record waits for the next write of
 * its session (docs/architecture/terminals.md, "Keys on Windows"). It is
 * longer than the time between the keys of a fast typist (15 to 40 ms in the
 * measurement of the app-windows job), and short enough that a program that
 * follows the release of a key gets it within 0.1 s.
 */
export const KEY_UP_HOLD = 100

/** A win32 input record of a keyup: `CSI Vk ; Sc ; Uc ; 0 ; Cs ; Rc _`. */
const keyUpRecord = (data: string) =>
  data.startsWith('\x1b[') && /^\d+;\d+;\d+;0;\d+;\d+_$/.test(data.slice(2))

type Send = (data: string, binary: boolean) => void

/**
 * Sends a lone win32 key-up record with the next write of the session, or
 * after {@link KEY_UP_HOLD} ms when no other input comes. A session has one
 * write in flight, and a keydown that comes during a write of a key-up waits
 * for its answer. The order of the records and the text does not change.
 */
export function holdKeyUps(send: Send): {
  send: Send
  dispose: () => void
} {
  let held = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  const take = () => {
    clearTimeout(timer)
    timer = undefined
    const data = held
    held = ''
    return data
  }
  const flush = () => {
    const data = take()
    if (data) send(data, false)
  }
  return {
    send(data, binary) {
      if (!binary && keyUpRecord(data)) {
        held += data
        timer ??= setTimeout(flush, KEY_UP_HOLD)
      } else if (binary) {
        flush()
        send(data, true)
      } else send(take() + data, false)
    },
    dispose: () => void take(),
  }
}
