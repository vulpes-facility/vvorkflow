import { type CDPSession, expect, test, type Page } from '@playwright/test'

declare global {
  interface Window {
    terminalInput?: string[]
    terminalOutput?: (data: string, passive?: boolean) => Promise<void>
  }
}

// The keys of a terminal of a session on Windows, as Windows Terminal 1.25
// sends them (docs/architecture/terminals.md, "Keys on Windows"): a win32
// input record for each keydown and keyup while ConPTY asks for them, and
// the Kitty keyboard protocol while the program pushed flags. A session on
// macOS or Linux keeps the keys of Terminal.app and GNOME Terminal. Each
// layout class of the keyboard rule (docs/architecture/workbench.md,
// "Keyboard") gives its keys as Chromium on Windows gives them: the key code
// of the layout, the position, and the character. CDP starts at the browser
// boundary: it does not exercise the keyboard driver or the IME of Windows.

const story = (id: string) =>
  `/iframe.html?id=screens-workbench--${id}&viewMode=story&globals=a11y.manual:!true&args=platform:windows`

/** A key as Chromium gives it: the character, the position, the key code. */
interface Key {
  key: string
  code: string
  keyCode: number
  text?: string
}

const shift: Key = { key: 'Shift', code: 'ShiftLeft', keyCode: 16 }
const control: Key = { key: 'Control', code: 'ControlLeft', keyCode: 17 }
const alt: Key = { key: 'Alt', code: 'AltLeft', keyCode: 18 }
const altGraph: Key = { key: 'AltGraph', code: 'AltRight', keyCode: 18 }
const enter: Key = { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' }

/** The CDP modifier bit of each modifier key. */
const bits: Record<string, number> = {
  Alt: 1,
  AltGraph: 1,
  Control: 2,
  Shift: 8,
}

/**
 * Presses `key` with the modifier keys held, as a keyboard does: each
 * modifier goes down, then the key goes down and up, then the modifiers go
 * up in the reverse order.
 */
async function press(client: CDPSession, key: Key, held: Key[] = []) {
  let modifiers = 0
  const send = (
    type: 'keyDown' | 'rawKeyDown' | 'keyUp',
    { key, code, keyCode, text }: Key,
  ) =>
    client.send('Input.dispatchKeyEvent', {
      type,
      key,
      code,
      windowsVirtualKeyCode: keyCode,
      modifiers,
      ...(text !== undefined && type === 'keyDown' && { text }),
    })
  // AltGr is Ctrl+Alt on Windows.
  const downs = held.flatMap((each) =>
    each === altGraph ? [control, altGraph] : [each],
  )
  for (const each of downs) {
    modifiers |= bits[each.key]
    await send('rawKeyDown', each)
  }
  await send(key.text === undefined ? 'rawKeyDown' : 'keyDown', key)
  await send('keyUp', key)
  for (const each of downs.reverse()) {
    modifiers &= ~bits[each.key]
    await send('keyUp', each)
  }
}

/**
 * One key of the Korean IME of Windows as Chromium's TSF bridge gives it: a
 * Process keydown, the edits of that key, and a keyup with only the position.
 */
async function imeKey(client: CDPSession, code: string, ...edits: string[]) {
  await client.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    windowsVirtualKeyCode: 229,
    key: 'Process',
    code,
  })
  for (const edit of edits)
    await client.send('Input.imeSetComposition', {
      text: edit,
      selectionStart: edit.length,
      selectionEnd: edit.length,
    })
  await client.send('Input.dispatchKeyEvent', { type: 'keyUp', code })
}

/** The win32 input record of a key: `CSI Vk;Sc;Uc;Kd;Cs;Rc _`. */
const record = (vk: number, sc: number, uc: number, down: boolean, cs = 0) =>
  `\x1b[${vk};${sc};${uc};${down ? 1 : 0};${cs};1_`

/** The control key states of a win32 input record. */
const LEFT_ALT = 0x2
const LEFT_CTRL = 0x8
const SHIFT = 0x10
const ENHANCED = 0x100

/** Both records of a key, with its scan code and its character. */
const both = (vk: number, sc: number, uc: number, cs = 0) =>
  record(vk, sc, uc, true, cs) + record(vk, sc, uc, false, cs)

/** The records of a modifier key around the records of the key it holds. */
const holding = (vk: number, sc: number, cs: number, inner: string) =>
  record(vk, sc, 0, true, cs) + inner + record(vk, sc, 0, false)

/** The records of Enter, Shift+Enter, Ctrl+Enter, and Alt+Enter. */
const enterRecords =
  both(13, 0x1c, 13) +
  holding(16, 0x2a, SHIFT, both(13, 0x1c, 13, SHIFT)) +
  holding(17, 0x1d, LEFT_CTRL, both(13, 0x1c, 10, LEFT_CTRL)) +
  holding(18, 0x38, LEFT_ALT, both(13, 0x1c, 13, LEFT_ALT))

/** The Kitty keys of Enter and its modifiers, with the flag 1 pushed. */
const enterKitty = '\r\x1b[13;2u\x1b[13;5u\x1b[13;3u'

async function pressEnters(client: CDPSession) {
  await press(client, enter)
  await press(client, enter, [shift])
  await press(client, enter, [control])
  await press(client, enter, [alt])
}

/** Gives xterm.js the system of WebView2, which it reads from the agent. */
const asWindows = (page: Page) =>
  page.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, 'platform', {
      get: () => 'Win32',
    }),
  )

/** Opens the terminal of `id`, after its output, and returns the input. */
async function openTerminal(page: Page, id: string) {
  await asWindows(page)
  await page.goto(story(id))
  const input = page.getByRole('textbox', { name: 'Terminal input' })
  await input.focus()
  await expect
    .poll(() => page.evaluate(() => !!window.terminalOutput))
    .toBe(true)
  // The output so far is in the terminal when the next write is.
  await page.evaluate(() => window.terminalOutput!(''))
  await page.evaluate(() => (window.terminalInput = []))
  return page.context().newCDPSession(page)
}

const sent = (page: Page) =>
  page.evaluate(() => (window.terminalInput ?? []).join(''))

/** One class of layouts: its printed letters, as Chromium on Windows gives them. */
interface LayoutClass {
  /** Keys that print a letter, and the records of each one. */
  letters: [Key, string][]
  /** Keys with AltGr that print a character, and the bytes of each one. */
  altGraph?: [Key, string][]
}

const layouts: Record<string, LayoutClass> = {
  'English (US)': {
    letters: [
      [{ key: 'a', code: 'KeyA', keyCode: 65, text: 'a' }, both(65, 0x1e, 97)],
      [{ key: 'z', code: 'KeyZ', keyCode: 90, text: 'z' }, both(90, 0x2c, 122)],
    ],
  },
  // The record has the key code of the layout and the scan code of the
  // position: Z is on the position of Y.
  'German (AltGr text)': {
    letters: [
      [{ key: 'z', code: 'KeyY', keyCode: 90, text: 'z' }, both(90, 0x15, 122)],
      [{ key: 'y', code: 'KeyZ', keyCode: 89, text: 'y' }, both(89, 0x2c, 121)],
    ],
    // AltGr+Q prints @ once, as text, as AltGr text always goes. xterm.js
    // sends no record for the keydown of AltGr (key AltGraph) and of Q, so
    // that the program never gets Ctrl+Alt+Q.
    altGraph: [
      [
        { key: '@', code: 'KeyQ', keyCode: 81, text: '@' },
        record(17, 0x1d, 0, true, LEFT_CTRL) +
          '@' +
          record(81, 0x10, 64, false, LEFT_CTRL | LEFT_ALT) +
          record(18, 0x38, 0, false, LEFT_CTRL | ENHANCED) +
          record(17, 0x1d, 0, false),
      ],
    ],
  },
  // A is on the position of Q, and Z on the position of W.
  'French (AZERTY)': {
    letters: [
      [{ key: 'a', code: 'KeyQ', keyCode: 65, text: 'a' }, both(65, 0x10, 97)],
      [{ key: 'z', code: 'KeyW', keyCode: 90, text: 'z' }, both(90, 0x11, 122)],
    ],
  },
  // A Hangul letter outside a composition, as with Ctrl: the control
  // character comes from the key code of the layout, as in Windows.
  'Korean (2-set)': {
    letters: [
      [
        { key: 'ㄱ', code: 'KeyR', keyCode: 82 },
        holding(17, 0x1d, LEFT_CTRL, both(82, 0x13, 18, LEFT_CTRL)),
      ],
    ],
  },
}

test.describe('the keys of a terminal of a session on Windows', () => {
  test.skip(
    ({ browserName }) => browserName !== 'chromium',
    'WebView2 uses Chromium.',
  )

  for (const [name, layout] of Object.entries(layouts)) {
    test(`send win32 input records with ${name}`, async ({ page }) => {
      const client = await openTerminal(page, 'terminal-windows')
      let expected = ''
      for (const [key, bytes] of layout.letters) {
        const held = key.key === 'ㄱ' ? [control] : []
        await press(client, key, held)
        expected += bytes
      }
      for (const [key, bytes] of layout.altGraph ?? []) {
        await press(client, key, [altGraph])
        expected += bytes
      }
      await pressEnters(client)
      expected += enterRecords
      await expect
        .poll(async () => JSON.stringify(await sent(page)))
        .toBe(JSON.stringify(expected))
    })

    test(`send the Kitty keys after a push with ${name}`, async ({ page }) => {
      const client = await openTerminal(page, 'terminal-windows')
      // The program pushes the flag 1 (disambiguate), as Claude Code does.
      // ConPTY keeps the win32 input mode on, so the Kitty keys come first.
      await page.evaluate(() => window.terminalOutput!('\x1b[>1u'))
      await pressEnters(client)
      await expect.poll(() => sent(page)).toBe(enterKitty)
      // After the pop, the records come back.
      await page.evaluate(() => window.terminalOutput!('\x1b[<u'))
      await page.evaluate(() => (window.terminalInput = []))
      await press(client, enter, [shift])
      await expect
        .poll(() => sent(page))
        .toBe(holding(16, 0x2a, SHIFT, both(13, 0x1c, 13, SHIFT)))
    })
  }

  // The IME owns its keys: the syllable goes once as text, and the keyups
  // of its keys go as records, which a reader of records ignores.
  test('send a Korean syllable as text, then Enter as records', async ({
    page,
  }) => {
    const client = await openTerminal(page, 'terminal-windows')
    await imeKey(client, 'KeyG', 'ㅎ')
    await imeKey(client, 'KeyK', '하')
    await imeKey(client, 'KeyS', '한')
    await client.send('Input.insertText', { text: '한' })
    await press(client, enter)
    await expect
      .poll(() => sent(page))
      .toBe(
        record(71, 0x22, 0, false) +
          record(75, 0x25, 0, false) +
          record(83, 0x1f, 0, false) +
          '한' +
          both(13, 0x1c, 13),
      )
  })

  test('send a Korean syllable as text, then the Kitty Enter', async ({
    page,
  }) => {
    const client = await openTerminal(page, 'terminal-windows')
    await page.evaluate(() => window.terminalOutput!('\x1b[>1u'))
    await imeKey(client, 'KeyG', 'ㅎ')
    await imeKey(client, 'KeyK', '하')
    await imeKey(client, 'KeyS', '한')
    await client.send('Input.insertText', { text: '한' })
    await press(client, enter, [shift])
    await expect.poll(() => sent(page)).toBe('한\x1b[13;2u')
  })

  // Terminal.app and GNOME Terminal take neither mode: Shift+Enter is CR.
  test('keep the keys of a session on macOS or Linux', async ({ page }) => {
    const client = await openTerminal(page, 'terminal-sizes')
    await page.evaluate(() => window.terminalOutput!('\x1b[?9001h\x1b[>1u'))
    await press(client, enter, [shift])
    await press(client, enter, [alt])
    await expect.poll(() => sent(page)).toBe('\r\x1b\r')
  })
})
