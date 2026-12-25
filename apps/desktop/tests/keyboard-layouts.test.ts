import { describe, expect, it } from 'vitest'
import {
  bindings,
  chord,
  commandOf,
  keysOf,
  normalize,
  shortcutKey,
  systemKeysOf,
} from '../src/pages/workbench/model/shortcuts.ts'
import {
  controlKey,
  terminalKeyTarget,
} from '../src/pages/workbench/model/terminal-keys.ts'
import { commandKey } from '../src/pages/workbench/model/command-input.ts'

// The keyboard rule of the workbench, the editor and the terminal
// (docs/architecture/workbench.md, "Keyboard"), with one layout for each
// class. The rule has no case for a layout: each class only checks it.

const platforms = ['macos', 'windows', 'linux'] as const
type Platform = (typeof platforms)[number]

/**
 * The keydown that the browser gives for a printed key of a layout: the
 * character of the layout (`key`, with Shift `shifted`) and the position
 * (`code`). A keyboard for a layout that is not Latin also prints the Latin
 * letters, and its shortcuts use them.
 */
type Printed = { key: string; shifted: string; code: string }
type Layout = Record<string, Printed>

/** Printed keys from `label: [key, code, shifted]`. Shift capitalizes by default. */
const keys = (
  entries: Record<string, [key: string, code: string, shifted?: string]>,
): Layout =>
  Object.fromEntries(
    Object.entries(entries).map(([label, [key, code, shifted]]) => [
      label,
      { key, code, shifted: shifted ?? key.toUpperCase() },
    ]),
  )

/** The letters of a layout that is not Latin, by their US position. */
const letters = (characters: Record<string, string>): Layout =>
  keys(
    Object.fromEntries(
      Object.entries(characters).map(([label, key]) => [
        label,
        [key, 'Key' + label.toUpperCase()],
      ]),
    ),
  )

const us = keys({
  ...Object.fromEntries(
    [...'abcdefghijklmnopqrstuvwxyz'].map((letter) => [
      letter,
      [letter, 'Key' + letter.toUpperCase()],
    ]),
  ),
  ...Object.fromEntries(
    [...'0123456789'].map((digit) => [
      digit,
      [digit, 'Digit' + digit, ')!@#$%^&*('[Number(digit)]],
    ]),
  ),
  ',': [',', 'Comma', '<'],
  '=': ['=', 'Equal', '+'],
  '-': ['-', 'Minus', '_'],
  // The + of the number pad, which each layout has.
  Plus: ['+', 'NumpadAdd', '+'],
  '`': ['`', 'Backquote', '~'],
  // The printed keys of Shift with the backquote and with -.
  '~': ['`', 'Backquote', '~'],
  _: ['-', 'Minus', '_'],
  '\\': ['\\', 'Backslash', '|'],
  "'": ["'", 'Quote', '"'],
  // The keys that print { and } with Shift.
  '[': ['[', 'BracketLeft', '{'],
  ']': [']', 'BracketRight', '}'],
  // The keys with a name, which each layout has.
  Tab: ['Tab', 'Tab', 'Tab'],
  PageUp: ['PageUp', 'PageUp', 'PageUp'],
  PageDown: ['PageDown', 'PageDown', 'PageDown'],
  Enter: ['Enter', 'Enter', 'Enter'],
  ArrowLeft: ['ArrowLeft', 'ArrowLeft', 'ArrowLeft'],
  ArrowRight: ['ArrowRight', 'ArrowRight', 'ArrowRight'],
})

/** A layout without the keys that it does not print. */
const without = (layout: Layout, ...labels: string[]): Layout =>
  Object.fromEntries(
    Object.entries(layout).filter(([label]) => !labels.includes(label)),
  )

const layouts: Record<string, Layout> = {
  // The base class: the character and the position agree.
  'English (US)': us,
  // Dead keys start a character; they are never a shortcut.
  'English (US, international)': {
    ...us,
    ...keys({
      '`': ['Dead', 'Backquote', 'Dead'],
      '~': ['Dead', 'Backquote', 'Dead'],
      "'": ['Dead', 'Quote', 'Dead'],
      '6': ['6', 'Digit6', 'Dead'],
    }),
  },
  // AltGr makes text, Y and Z change places, and ^ is a dead key. = needs
  // Shift on the key of 0, and - has the place of / on a US layout.
  German: without(
    {
      ...us,
      ...keys({
        y: ['y', 'KeyZ'],
        z: ['z', 'KeyY'],
        ',': [',', 'Comma', ';'],
        '-': ['-', 'Slash', '_'],
        _: ['-', 'Slash', '_'],
        '`': ['Dead', 'Backquote', '°'],
        '~': ['Dead', 'Backquote', '°'],
        // \ needs AltGr; the key of \ on a US layout prints #.
        '\\': ['#', 'Backslash', "'"],
      }),
    },
    '=',
  ),
  // Latin letters move, and the number row needs Shift for the digits.
  'French AZERTY': {
    ...us,
    ...keys({
      a: ['a', 'KeyQ'],
      q: ['q', 'KeyA'],
      z: ['z', 'KeyW'],
      w: ['w', 'KeyZ'],
      m: ['m', 'Semicolon'],
      ',': [',', 'KeyM', '?'],
      '0': ['à', 'Digit0', '0'],
      '1': ['&', 'Digit1', '1'],
      '3': ['"', 'Digit3', '3'],
      '7': ['è', 'Digit7', '7'],
      // - is on the key of 6 of the number row, and _ on the key of 8.
      '-': ['-', 'Digit6', '6'],
      _: ['_', 'Digit8', '8'],
      '~': ['²', 'Backquote', '²'],
      // \ needs AltGr; the key of \ on a US layout prints *.
      '\\': ['*', 'Backslash', 'µ'],
    }),
  },
  // Not Latin, with an IME: the keys give Hangul jamo.
  Korean: {
    ...us,
    ...letters({
      q: 'ㅂ',
      w: 'ㅈ',
      e: 'ㄷ',
      r: 'ㄱ',
      t: 'ㅅ',
      y: 'ㅛ',
      u: 'ㅕ',
      i: 'ㅑ',
      o: 'ㅐ',
      p: 'ㅔ',
      a: 'ㅁ',
      s: 'ㄴ',
      d: 'ㅇ',
      f: 'ㄹ',
      g: 'ㅎ',
      h: 'ㅗ',
      j: 'ㅓ',
      k: 'ㅏ',
      l: 'ㅣ',
      z: 'ㅋ',
      x: 'ㅌ',
      c: 'ㅊ',
      v: 'ㅍ',
      b: 'ㅠ',
      n: 'ㅜ',
      m: 'ㅡ',
    }),
  },
  // Not Latin, with no Latin letters in the layout: also its punctuation
  // keys give other characters.
  Russian: {
    ...us,
    ...letters({
      q: 'й',
      w: 'ц',
      e: 'у',
      r: 'к',
      t: 'е',
      y: 'н',
      u: 'г',
      i: 'ш',
      o: 'щ',
      p: 'з',
      a: 'ф',
      s: 'ы',
      d: 'в',
      f: 'а',
      g: 'п',
      h: 'р',
      j: 'о',
      k: 'л',
      l: 'д',
      z: 'я',
      x: 'ч',
      c: 'с',
      v: 'м',
      b: 'и',
      n: 'т',
      m: 'ь',
    }),
    ...keys({
      ',': ['б', 'Comma'],
      '`': ['ё', 'Backquote'],
      '~': ['ё', 'Backquote'],
      '\\': ['\\', 'Backslash', '/'],
      "'": ['э', 'Quote'],
      '3': ['3', 'Digit3', '№'],
    }),
  },
}

type Modifiers = Partial<
  Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>
>

/**
 * The keydown of a printed key with modifiers, as a plain object. With
 * Command, WKWebView gives the character of the key without Shift:
 * Command+Shift+] gives `]`.
 */
function keydown(
  printed: Printed,
  modifiers: Modifiers = {},
  extra: { altGraph?: boolean; isComposing?: boolean; keyCode?: number } = {},
) {
  return {
    key:
      modifiers.shiftKey && !modifiers.metaKey ? printed.shifted : printed.key,
    code: printed.code,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...modifiers,
    isComposing: extra.isComposing ?? false,
    keyCode: extra.keyCode ?? 0,
    repeat: false,
    defaultPrevented: false,
    getModifierState: (name: string) =>
      name === 'AltGraph' && extra.altGraph === true,
  }
}

/**
 * The keydown of one press of a key of the table, such as `mod+shift+b`, on
 * a layout.
 */
function pressKey(layout: Layout, key: string, os: Platform) {
  const parts = key.split('+')
  const label = parts.pop() ?? ''
  const mac = os === 'macos'
  const printed = layout[label]
  if (!printed) throw new Error('No printed key ' + label)
  return keydown(printed, {
    metaKey: mac && (parts.includes('mod') || parts.includes('cmd')),
    ctrlKey: parts.includes('ctrl') || (!mac && parts.includes('mod')),
    altKey: parts.includes('alt'),
    shiftKey: parts.includes('shift'),
  })
}

/** The keys of the table and of the system on a platform. */
const tableKeys = (os: Platform) => [
  ...Object.keys(bindings).flatMap((id) => keysOf(id, os)),
  ...systemKeysOf(os),
]

/** Whether a key gives one ASCII character. */
const ascii = (key: string) => /^[\x20-\x7e]$/.test(key)

/**
 * Windows can give AltGr as Ctrl+Alt. There a key that is not one ASCII
 * character is text, as CodeMirror reads it, also without the AltGraph
 * state. A layout that is not Latin reaches those keys by its Latin letters.
 */
const windowsAltGraph = (
  event: { key: string; ctrlKey: boolean; altKey: boolean },
  os: Platform,
) => os === 'windows' && event.ctrlKey && event.altKey && !ascii(event.key)

/**
 * The keys of the table that a layout does not print as the table names
 * them. Zoom has another key (docs/architecture/terminals.md, "Zoom"); each
 * other command has no default key on the layout, and the user can set one
 * in Hotkeys (docs/architecture/workbench.md, "Keyboard").
 */
const unprinted: Record<string, readonly string[]> = {
  'English (US, international)': ['~'],
  German: ['=', '~', '\\'],
  'French AZERTY': ['-', '_', '~', '\\'],
  Russian: ['~'],
}

describe.each(Object.entries(layouts))('the layout %s', (name, layout) => {
  it('runs each command of the window by the key that is printed on it', () => {
    for (const os of platforms)
      for (const key of tableKeys(os))
        key.split(' ').forEach((stroke, index) => {
          const label = stroke.slice(stroke.lastIndexOf('+') + 1)
          if (unprinted[name]?.includes(label)) return
          const event = pressKey(layout, stroke, os)
          // The second press of a chord needs no modifier.
          expect(chord(event, os, index > 0), `${os} ${key}`).toBe(
            windowsAltGraph(event, os) ? undefined : normalize(stroke, os),
          )
        })
  })

  it('records a digit of the number row as the digit, also when the layout needs Shift for it', () => {
    for (const os of platforms) {
      const mod = os === 'macos' ? { metaKey: true } : { ctrlKey: true }
      for (const digit of ['1', '3', '7']) {
        expect(chord(keydown(layout[digit]!, mod), os), os).toBe('mod+' + digit)
        expect(
          chord(keydown(layout[digit]!, { ...mod, shiftKey: true }), os),
          os,
        ).toBe('mod+shift+' + digit)
      }
    }
  })

  it('gives the terminal keys of each system to the same printed keys', () => {
    const ctrl = { ctrlKey: true }
    const shifted = { ctrlKey: true, shiftKey: true }
    const cmd = { metaKey: true }
    const target = (label: string, modifiers: Modifiers, os: Platform) =>
      terminalKeyTarget(keydown(layout[label]!, modifiers), os)
    expect(target('v', ctrl, 'windows')).toBe('paste')
    expect(target('c', ctrl, 'windows')).toBe('copy')
    expect(target('a', shifted, 'windows')).toBe('selectAll')
    expect(target('w', ctrl, 'windows')).toBe('terminal')
    expect(target('z', ctrl, 'windows')).toBe('terminal')
    expect(target('v', cmd, 'macos')).toBe('paste')
    expect(target('c', cmd, 'macos')).toBe('copy')
    expect(target('v', { ...cmd, shiftKey: true }, 'macos')).toBe('selection')
    expect(target('w', cmd, 'macos')).toBe('workbench')
    expect(target('c', ctrl, 'macos')).toBe('terminal')
    expect(target('v', shifted, 'linux')).toBe('clipboard')
    expect(target('c', shifted, 'linux')).toBe('copy')
    expect(target('c', ctrl, 'linux')).toBe('terminal')
    for (const os of ['windows', 'linux'] as const)
      expect(target('e', shifted, os), os).toBe('workbench')
  })

  it('sends the control character of the printed letter to the program', () => {
    for (const label of ['a', 'q', 'w', 'z', 'v']) {
      const control = String.fromCharCode(label.charCodeAt(0) - 96)
      // Only Windows sends Ctrl+Alt letters itself: xterm leaves them there.
      const alt = keydown(layout[label]!, { ctrlKey: true, altKey: true })
      expect(controlKey(alt, 'windows'), label).toBe(
        windowsAltGraph(alt, 'windows') ? undefined : '\x1b' + control,
      )
      for (const os of ['windows', 'linux'] as const)
        expect(
          controlKey(
            keydown(layout[label]!, { ctrlKey: true, shiftKey: true }),
            os,
          ),
          `${os} ${label}`,
        ).toBe(control)
    }
  })

  it('reads a writing key by the US character of its position when the layout gives no ASCII character', () => {
    for (const os of platforms)
      for (const label of [',', '`', "'"]) {
        const printed = layout[label]!
        expect(
          shortcutKey(keydown(printed, { ctrlKey: true }), os),
          `${os} ${label}`,
        ).toBe(ascii(printed.key) ? printed.key : label)
      }
  })
})

describe('Alt alone with a key', () => {
  it('is the printed letter on each layout, as Ctrl and Command are', () => {
    for (const [name, layout] of Object.entries(layouts))
      for (const os of platforms) {
        expect(chord(keydown(layout.z!, { altKey: true }), os), name).toBe(
          'alt+z',
        )
        // Not an AltGr text: on Windows AltGr comes as Ctrl+Alt.
        expect(
          chord(keydown(layout.z!, { altKey: true, ctrlKey: true }), os),
          name,
        ).toBe(
          os === 'windows' && !ascii(layout.z!.key)
            ? undefined
            : normalize('ctrl+alt+z', os),
        )
      }
    // On German QWERTZ and French AZERTY, Z is not at the US position of Z.
    expect(layouts.German!.z!.code).toBe('KeyY')
    expect(layouts['French AZERTY']!.z!.code).toBe('KeyW')
  })

  it('is no key with AltGr, or in an IME composition', () => {
    for (const os of platforms) {
      expect(
        chord(
          keydown(layouts.German!.z!, { altKey: true }, { altGraph: true }),
          os,
        ),
      ).toBeUndefined()
      for (const extra of [{ isComposing: true }, { keyCode: 229 }])
        expect(
          chord(keydown(layouts.Korean!.z!, { altKey: true }, extra), os),
        ).toBeUndefined()
    }
  })

  it('stays with the program in a terminal on Windows and Linux', () => {
    for (const layout of [layouts['English (US)']!, layouts.Korean!])
      for (const os of ['windows', 'linux'] as const)
        expect(
          terminalKeyTarget(keydown(layout.z!, { altKey: true }), os),
        ).toBe('terminal')
  })
})

describe('Ctrl with a digit in a terminal with no keyboard mode', () => {
  // Windows Terminal (`_makeCtrlChar`) and VTE (`keymap.cc`): Ctrl+2 to
  // Ctrl+8 give NUL, ESC, FS, GS, RS, US and DEL.
  const controls: Record<string, string> = {
    '2': '\x00',
    '3': '\x1b',
    '4': '\x1c',
    '5': '\x1d',
    '6': '\x1e',
    '7': '\x1f',
    '8': '\x7f',
  }

  it('gives the control character of the digit of the position on each layout', () => {
    for (const [name, layout] of Object.entries(layouts))
      for (const os of platforms) {
        for (const [digit, control] of Object.entries(controls)) {
          const printed = layout[digit]!
          expect(
            controlKey(keydown(printed, { ctrlKey: true }), os),
            `${name} ${os} ${digit}`,
          ).toBe(control)
        }
        // Ctrl+1 and Ctrl+9 have no control character, and send the
        // character that the layout prints, as libX11 does: & on AZERTY.
        for (const digit of ['1', '9']) {
          const printed = layout[digit]!
          expect(
            controlKey(keydown(printed, { ctrlKey: true }), os),
            `${name} ${os} ${digit}`,
          ).toBe(printed.key)
          expect(
            controlKey(keydown(printed, { ctrlKey: true, shiftKey: true }), os),
            `${name} ${os} shift ${digit}`,
          ).toBe(printed.shifted)
        }
        // The terminals of the systems keep Ctrl+0 for the reset of their
        // zoom.
        for (const modifiers of [
          { ctrlKey: true },
          { ctrlKey: true, shiftKey: true },
        ])
          expect(
            controlKey(keydown(layout['0']!, modifiers), os),
            `${name} ${os} 0`,
          ).toBeUndefined()
      }
  })

  it('gives NUL for Ctrl+Shift+2, the key of @ on a US layout', () => {
    for (const [name, layout] of Object.entries(layouts))
      for (const os of platforms)
        expect(
          controlKey(
            keydown(layout['2']!, { ctrlKey: true, shiftKey: true }),
            os,
          ),
          `${name} ${os}`,
        ).toBe('\x00')
  })

  it('gives no control character for the text of AltGr or a key of an IME', () => {
    // German AltGr+2 gives ², and AltGr+7 gives {.
    for (const printed of [
      { ...layouts.German!['2']!, key: '²' },
      { ...layouts.German!['7']!, key: '{' },
    ])
      for (const os of ['windows', 'linux'] as const) {
        const altGraph = { ctrlKey: true, altKey: true }
        expect(
          controlKey(keydown(printed, altGraph, { altGraph: true }), os),
        ).toBeUndefined()
        expect(controlKey(keydown(printed, altGraph), os)).toBeUndefined()
      }
    for (const os of platforms)
      for (const extra of [{ isComposing: true }, { keyCode: 229 }])
        expect(
          controlKey(
            keydown(layouts.Korean!['2']!, { ctrlKey: true }, extra),
            os,
          ),
        ).toBeUndefined()
  })
})

describe('the zoom keys', () => {
  const zoom = (
    printed: Printed,
    modifiers: Modifiers,
    os: Platform,
    extra?: Parameters<typeof keydown>[2],
  ) => {
    const event = keydown(printed, modifiers, extra)
    return {
      command: commandOf(chord(event, os) ?? '', os),
      target: terminalKeyTarget(event, os),
      control: controlKey(event, os),
    }
  }
  const pad = (key: string, code: string): Printed => ({
    key,
    code,
    shifted: key,
  })
  const german = layouts.German!
  const azerty = layouts['French AZERTY']!
  // The key of + of a German layout, with * on Shift.
  const germanPlus: Printed = { key: '+', code: 'BracketRight', shifted: '*' }

  it('zoom the terminal by the keys of each layout on Windows and Linux, with Ctrl', () => {
    const ctrl = { ctrlKey: true }
    const shifted = { ctrlKey: true, shiftKey: true }
    for (const os of ['windows', 'linux'] as const) {
      const cases: [Printed, Modifiers, string][] = [
        ...['English (US)', 'Korean', 'Russian', 'French AZERTY'].flatMap(
          (name): [Printed, Modifiers, string][] => [
            [layouts[name]!['=']!, ctrl, 'zoom-in'],
            // US Ctrl+Shift+= gives +.
            [layouts[name]!['=']!, shifted, 'zoom-in'],
          ],
        ),
        [germanPlus, ctrl, 'zoom-in'],
        [german['-']!, ctrl, 'zoom-out'],
        [layouts['English (US)']!['-']!, ctrl, 'zoom-out'],
        [pad('+', 'NumpadAdd'), ctrl, 'zoom-in'],
        [pad('-', 'NumpadSubtract'), ctrl, 'zoom-out'],
        // The 0 of the number pad with NumLock, and of the number row of
        // each layout, also à of AZERTY.
        [pad('0', 'Numpad0'), ctrl, 'zoom-reset'],
        ...Object.values(layouts).map(
          (layout): [Printed, Modifiers, string] => [
            layout['0']!,
            ctrl,
            'zoom-reset',
          ],
        ),
      ]
      for (const [printed, modifiers, command] of cases) {
        const label = `${os} ${printed.code} ${JSON.stringify(modifiers)}`
        const result = zoom(printed, modifiers, os)
        expect(result.command, label).toBe(command)
        expect(result.target, label).toBe('workbench')
      }
    }
  })

  it('zoom with Command on macOS and leave Control to the terminal', () => {
    const us = layouts['English (US)']!
    const cmd = { metaKey: true }
    for (const [printed, modifiers, command] of [
      [us['=']!, cmd, 'zoom-in'],
      [us['=']!, { metaKey: true, shiftKey: true }, 'zoom-in'],
      [germanPlus, cmd, 'zoom-in'],
      [us['-']!, cmd, 'zoom-out'],
      [us['0']!, cmd, 'zoom-reset'],
    ] as const) {
      const result = zoom(printed, modifiers, 'macos')
      expect(result.command, printed.code).toBe(command)
      expect(result.target, printed.code).toBe('workbench')
    }
    for (const label of ['=', '-', '0'])
      expect(zoom(us[label]!, { ctrlKey: true }, 'macos').target, label).toBe(
        'terminal',
      )
  })

  it('keep Ctrl+Shift+-, Insert of the number pad, and - of AZERTY for the terminal', () => {
    const shifted = { ctrlKey: true, shiftKey: true }
    for (const os of platforms) {
      // US Ctrl+Shift+- gives _, the US of readline undo. It is Go forward
      // of VS Code on macOS and Linux, and no zoom key.
      const underscore = zoom(layouts['English (US)']!['-']!, shifted, os)
      expect(underscore.command, os).toBe(
        os === 'windows' ? undefined : 'go-forward',
      )
      expect(underscore.target, os).toBe('terminal')
      expect(underscore.control, os).toBe('\x1f')
      // AZERTY prints - on the key of 6, which stays Ctrl+6: Focus editor
      // group 6, and RS in the terminal (#295).
      const minus = zoom(azerty['-']!, { ctrlKey: true }, os)
      expect(minus.command, os).toBe(
        os === 'macos' ? undefined : 'focus-group-6',
      )
      expect(minus.target, os).toBe('terminal')
      expect(minus.control, os).toBe('\x1e')
    }
    // The 0 of the number pad without NumLock is Insert: Ctrl+Insert copies.
    for (const os of ['windows', 'linux'] as const) {
      const insert = zoom(pad('Insert', 'Numpad0'), { ctrlKey: true }, os)
      expect(insert.command, os).toBeUndefined()
      expect(insert.target, os).toBe('copy')
    }
  })

  it('stay with the IME while it composes', () => {
    for (const os of platforms) {
      const event = keydown(
        layouts.Korean!['=']!,
        { ctrlKey: true },
        {
          keyCode: 229,
        },
      )
      expect(chord(event, os), os).toBeUndefined()
      expect(terminalKeyTarget(event, os), os).toBe('ime')
    }
  })
})

describe('the keys of an IME composition (Korean)', () => {
  const korean = layouts.Korean!
  const composing = [
    { isComposing: true },
    { keyCode: 229 },
    { isComposing: true, keyCode: 229 },
  ]

  it('run no command of the window', () => {
    for (const os of platforms)
      for (const extra of composing)
        for (const key of tableKeys(os).flatMap((each) => each.split(' '))) {
          const event = { ...pressKey(korean, key, os), ...extra }
          expect(chord(event, os), `${os} ${key}`).toBeUndefined()
          expect(
            commandKey({
              ...event,
              key: 'Process',
            } as unknown as KeyboardEvent),
            key,
          ).toBe(false)
        }
  })

  it('stay with the IME in the terminal', () => {
    for (const os of platforms)
      for (const extra of composing)
        for (const modifiers of [
          {},
          { ctrlKey: true },
          { ctrlKey: true, shiftKey: true },
          { metaKey: true },
        ]) {
          const event = keydown(korean.v!, modifiers, extra)
          expect(terminalKeyTarget(event, os), os).toBe('ime')
          expect(controlKey(event, os), os).toBeUndefined()
        }
  })
})

describe('the text of AltGr (German)', () => {
  const german = layouts.German!
  // AltGr+Q gives @, AltGr+E gives € and AltGr+7 gives {.
  const altGraph = [
    { ...german.q!, key: '@' },
    { ...german.e!, key: '€' },
    { ...german['7']!, key: '{' },
  ]

  it('is text, never a command or a control character', () => {
    for (const printed of altGraph) {
      for (const os of ['windows', 'linux'] as const) {
        const event = keydown(
          printed,
          { ctrlKey: true, altKey: true },
          { altGraph: true },
        )
        expect(chord(event, os), os).toBeUndefined()
        expect(terminalKeyTarget(event, os), os).toBe('terminal')
        expect(controlKey(event, os), os).toBeUndefined()
      }
      // From the left Ctrl and Alt, Windows makes AltGr text without the
      // AltGraph state.
      const bare = keydown(printed, { ctrlKey: true, altKey: true })
      expect(chord(bare, 'windows'), printed.key).toBeUndefined()
      expect(controlKey(bare, 'windows'), printed.key).toBeUndefined()
    }
  })
})

describe('a dead key', () => {
  const international = layouts['English (US, international)']!
  const dead = [international["'"]!, international['`']!, layouts.German!['`']!]

  it('is never a command or a control character, and reaches the program', () => {
    for (const printed of dead)
      for (const os of platforms) {
        for (const modifiers of [
          { ctrlKey: true },
          { metaKey: true },
          { ctrlKey: true, shiftKey: true },
        ]) {
          const event = keydown(printed, modifiers)
          expect(chord(event, os), os).toBeUndefined()
          expect(controlKey(event, os), os).toBeUndefined()
        }
        expect(terminalKeyTarget(keydown(printed), os), os).toBe('terminal')
      }
  })

  it('makes text with Ctrl+Alt on Windows', () => {
    for (const printed of dead) {
      const event = keydown(printed, { ctrlKey: true, altKey: true })
      expect(shortcutKey(event, 'windows')).toBeUndefined()
      expect(controlKey(event, 'windows')).toBeUndefined()
    }
  })
})
