import { expect, test, type CDPSession, type Page } from '@playwright/test'

declare global {
  interface Window {
    terminalInput?: string[]
  }
}

// The control characters of Ctrl and a key in a terminal with no keyboard
// mode (docs/architecture/terminals.md, "Control keys"): Ctrl+2 to Ctrl+8
// give NUL, ESC, FS, GS, RS, US and DEL, and Ctrl+1 and Ctrl+9 the digit,
// as libX11, Windows Terminal and VTE do.

type Platform = 'macos' | 'linux' | 'windows'

const story = (platform: Platform) =>
  `/iframe.html?id=screens-workbench--terminal&viewMode=story&globals=a11y.manual:!true&args=platform:${platform}`

async function openTerminal(page: Page, platform: Platform) {
  await page.goto(story(platform))
  await page
    .locator('.xterm-screen')
    .filter({ visible: true })
    .first()
    .waitFor()
  await page.getByRole('textbox', { name: 'Terminal input' }).focus()
  await page.evaluate(() => {
    window.terminalInput = []
  })
}

const inputOf = (page: Page) =>
  page.evaluate(() => (window.terminalInput ?? []).join(''))

for (const platform of ['linux', 'windows', 'macos'] as const)
  test(`Ctrl with a digit sends the control character of the digit (${platform})`, async ({
    page,
  }) => {
    await openTerminal(page, platform)
    // Ctrl+1 and Ctrl+9 have no control character, and send the digit, as
    // libX11 does. Ctrl+0 sends nothing: the terminals of the systems keep
    // it for their zoom.
    for (const digit of '1234567890')
      await page.keyboard.press(`Control+${digit}`)
    await page.keyboard.press('Control+a')
    await expect
      .poll(() => inputOf(page))
      .toBe('1\x00\x1b\x1c\x1d\x1e\x1f\x7f9\x01')
  })

for (const platform of ['windows', 'linux'] as const)
  test(`Ctrl+Shift with a digit focuses an editor group and sends nothing to the program (${platform})`, async ({
    page,
  }) => {
    await openTerminal(page, platform)
    const input = page.getByRole('textbox', { name: 'Terminal input' })
    // The window has one editor group: Ctrl+Shift+1 focuses its active tab,
    // the terminal, and Ctrl+Shift+2 finds no group.
    for (const digit of '123456789')
      await page.keyboard.press(`Control+Shift+${digit}`)
    await expect(input).toBeFocused()
    await page.keyboard.press('Control+a')
    await expect.poll(() => inputOf(page)).toBe('\x01')
  })

test('Ctrl+Shift+2 sends NUL on macOS, where Ctrl goes to the program', async ({
  page,
}) => {
  await openTerminal(page, 'macos')
  await page.keyboard.press('Control+Shift+2')
  await page.keyboard.press('Control+Space')
  await expect.poll(() => inputOf(page)).toBe('\x00\x00')
})

/** A key as Chromium on Windows gives it: the character, the position, the key code. */
async function press(
  client: CDPSession,
  key: string,
  code: string,
  keyCode: number,
) {
  const control = { key: 'Control', code: 'ControlLeft', keyCode: 17 }
  const send = (
    type: 'rawKeyDown' | 'keyUp',
    each: { key: string; code: string; keyCode: number },
    modifiers: number,
  ) =>
    client.send('Input.dispatchKeyEvent', {
      type,
      key: each.key,
      code: each.code,
      windowsVirtualKeyCode: each.keyCode,
      modifiers,
    })
  await send('rawKeyDown', control, 2)
  await send('rawKeyDown', { key, code, keyCode }, 2)
  await send('keyUp', { key, code, keyCode }, 2)
  await send('keyUp', control, 0)
}

test('Ctrl with a digit of French AZERTY and a letter of Korean follows the position', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'CDP key events are of Chromium')
  await openTerminal(page, 'windows')
  const client = await page.context().newCDPSession(page)
  // AZERTY prints & on the key of 1, é on the key of 2, and " on the key
  // of 3.
  await press(client, '&', 'Digit1', 49)
  await press(client, 'é', 'Digit2', 50)
  await press(client, '"', 'Digit3', 51)
  // Korean prints ㅋ on the key of Z.
  await press(client, 'ㅋ', 'KeyZ', 90)
  await expect.poll(() => inputOf(page)).toBe('&\x00\x1b\x1a')
})
