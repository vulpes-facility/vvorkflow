import { expect, test, type Page } from '@playwright/test'

declare global {
  interface Window {
    terminalInput?: string[]
    terminalOutput?: (data: string, passive?: boolean) => Promise<void>
  }
}

// The paste warnings of Windows Terminal 1.25 on Windows, and none on macOS
// and Linux (docs/architecture/terminals.md, "Paste warnings").

type Platform = 'macos' | 'linux' | 'windows'

async function openTerminal(page: Page, platform: Platform) {
  await page.goto(
    `/iframe.html?id=screens-workbench--terminal-sizes&viewMode=story&globals=a11y.manual:!true&args=platform:${platform}`,
  )
  await page
    .locator('.xterm-screen')
    .filter({ visible: true })
    .first()
    .waitFor()
  const input = page.getByRole('textbox', { name: 'Terminal input' })
  await input.focus()
  await page.evaluate(() => {
    window.terminalInput = []
  })
  return input
}

/** A paste of the WebView with `text` in its clipboard data, as Ctrl+V gives it. */
const paste = (page: Page, text: string) =>
  page.evaluate((text) => {
    const data = new DataTransfer()
    data.setData('text/plain', text)
    document.querySelector('.xterm-helper-textarea:focus')!.dispatchEvent(
      new ClipboardEvent('paste', {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    )
  }, text)

const sent = (page: Page) =>
  page.evaluate(() => (window.terminalInput ?? []).join(''))

test('a paste of more than one line asks first on Windows, and Cancel sends nothing', async ({
  page,
}) => {
  const input = await openTerminal(page, 'windows')
  await paste(page, 'make\nmake install')
  const dialog = page.getByRole('dialog', { name: 'Paste more than one line?' })
  await expect(dialog).toHaveAccessibleDescription(
    'A shell can run each line of the text as a command.',
  )
  await expect(dialog.getByLabel('Start of the text')).toHaveText(
    'make\nmake install',
  )
  const pasteButton = dialog.getByRole('button', { name: 'Paste' })
  await expect(pasteButton).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(input).toBeFocused()
  await page.keyboard.type('a')
  await expect.poll(() => sent(page)).toBe('a')

  await paste(page, 'make\nmake install')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(input).toBeFocused()

  await paste(page, 'make\nmake install')
  await pasteButton.click()
  await expect(input).toBeFocused()
  await expect.poll(() => sent(page)).toBe('amake\rmake install')
  // The input after the paste goes after it.
  await page.keyboard.press('Enter')
  await expect.poll(() => sent(page)).toBe('amake\rmake install\r')
})

test('a program with bracketed paste gets lines with no question on Windows, and a large paste still asks', async ({
  page,
}) => {
  await openTerminal(page, 'windows')
  await page.evaluate(() => window.terminalOutput!('\x1b[?2004h'))
  await paste(page, 'one\ntwo')
  await expect.poll(() => sent(page)).toBe('\x1b[200~one\rtwo\x1b[201~')
  await expect(page.getByRole('dialog')).toHaveCount(0)

  const large = 'x'.repeat(5 * 1024 + 1)
  await paste(page, large)
  const dialog = page.getByRole('dialog', {
    name: 'Paste a large text?',
  })
  await expect(dialog).toHaveAccessibleDescription(
    'The text is longer than 5 KiB.',
  )
  await expect(dialog.getByLabel('Start of the text')).toHaveCount(0)
  await page.keyboard.press('Enter')
  await expect
    .poll(() => sent(page))
    .toBe(`\x1b[200~one\rtwo\x1b[201~\x1b[200~${large}\x1b[201~`)
})

test('a paste of one line loses the white space at its end on Windows, with no question', async ({
  page,
}) => {
  await openTerminal(page, 'windows')
  await paste(page, 'echo hi \r\n')
  await expect.poll(() => sent(page)).toBe('echo hi')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('the menu Paste asks about lines on Windows too', async ({ page }) => {
  const input = await openTerminal(page, 'windows')
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { readText: async () => 'one\ntwo' },
    })
  })
  await page.locator('.xterm-screen').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Paste' }).click()
  await page
    .getByRole('dialog', { name: 'Paste more than one line?' })
    .getByRole('button', { name: 'Paste' })
    .click()
  await expect(input).toBeFocused()
  await expect.poll(() => sent(page)).toBe('one\rtwo')
})

for (const platform of ['macos', 'linux'] as const)
  test(`a paste of lines or of more than 5 KiB asks nothing on ${platform}`, async ({
    page,
  }) => {
    await openTerminal(page, platform)
    const large = 'x'.repeat(5 * 1024 + 1)
    await paste(page, 'one\ntwo\n')
    await paste(page, large)
    await expect.poll(() => sent(page)).toBe(`one\rtwo\r${large}`)
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

for (const platform of ['windows', 'linux'] as const)
  test(`the Edit menu Paste goes as a paste of the terminal on ${platform}`, async ({
    page,
  }) => {
    const input = await openTerminal(page, platform)
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: { readText: async () => 'one\ntwo' },
      })
      return window.terminalOutput!('\x1b[?2004h')
    })
    await page
      .getByRole('menubar', { name: 'Menu' })
      .getByRole('menuitem', { name: 'Edit', exact: true })
      .click()
    await page.getByRole('menuitem', { name: 'Paste', exact: true }).click()
    await expect(input).toBeFocused()
    // The program gets bracketed paste and CR, not the raw text.
    await expect.poll(() => sent(page)).toBe('\x1b[200~one\rtwo\x1b[201~')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

test('the Edit menu Paste asks about lines on Windows', async ({ page }) => {
  const input = await openTerminal(page, 'windows')
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { readText: async () => 'one\ntwo' },
    })
  })
  await page
    .getByRole('menubar', { name: 'Menu' })
    .getByRole('menuitem', { name: 'Edit', exact: true })
    .click()
  await page.getByRole('menuitem', { name: 'Paste', exact: true }).click()
  await page
    .getByRole('dialog', { name: 'Paste more than one line?' })
    .getByRole('button', { name: 'Cancel' })
    .click()
  await expect(input).toBeFocused()
  await page.keyboard.type('a')
  await expect.poll(() => sent(page)).toBe('a')
})
