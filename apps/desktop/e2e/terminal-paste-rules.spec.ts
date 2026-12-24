import { expect, test, type Page } from '@playwright/test'

declare global {
  interface Window {
    terminalInput?: string[]
    terminalOutput?: (data: string, passive?: boolean) => Promise<void>
  }
}

// The paste rules of the standard terminal of each system: the warnings of
// Windows Terminal 1.25 on Windows and none on macOS and Linux, and the
// filter of Windows Terminal, of VTE, and none on macOS
// (docs/architecture/terminals.md, "Paste warnings" and "Paste filter").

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

/** A paste of the WebView with only an image in its clipboard data. */
const pasteImage = (page: Page) =>
  page.evaluate(() => {
    const data = new DataTransfer()
    data.items.add(new File(['png'], 'image.png', { type: 'image/png' }))
    document.querySelector('.xterm-helper-textarea:focus')!.dispatchEvent(
      new ClipboardEvent('paste', {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    )
  })

/** Each write of the terminal to its session. */
const writes = (page: Page) =>
  page.evaluate(() => [...(window.terminalInput ?? [])])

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
  // Enter goes to Paste only after the dialog gives it the focus.
  await expect(dialog.getByRole('button', { name: 'Paste' })).toBeFocused()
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

test('an empty paste on Windows writes nothing with no bracketed paste, and only the markers with it', async ({
  page,
}) => {
  await openTerminal(page, 'windows')
  // The session of the story writes its first screen before its late size.
  await expect(page.locator('.xterm-accessibility-tree')).toContainText('A')
  await page.evaluate(() => {
    const copies: string[] = []
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => void copies.push(text) },
    })
    Object.assign(window, { copies })
    return window.terminalOutput!('\x1b[2J\x1b[Hsample text')
  })
  const screen = (await page.locator('.xterm-screen').boundingBox())!
  await page.mouse.move(screen.x + 1, screen.y + 5)
  await page.mouse.down()
  await page.mouse.move(screen.x + 80, screen.y + 5, { steps: 6 })
  await page.mouse.up()
  // Only white space is empty after the trim, and an image has no text. A
  // paste of nothing is no input, so the selection stays, and Enter copies
  // it instead of going to the program.
  await paste(page, ' \r\n\t ')
  await pasteImage(page)
  await page.keyboard.press('Enter')
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { copies: string[] }).copies),
    )
    .toEqual([expect.stringMatching(/^sample/)])
  await page.keyboard.type('a')
  await expect.poll(() => writes(page)).toEqual(['a'])
  // With bracketed paste, the program learns of the paste and can read the
  // image of the clipboard, as Codex CLI does.
  await page.evaluate(() => window.terminalOutput!('\x1b[?2004h'))
  await pasteImage(page)
  await expect.poll(() => writes(page)).toEqual(['a', '\x1b[200~\x1b[201~'])
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('a dropped queue on Windows closes its question and sends nothing', async ({
  page,
}) => {
  const input = await openTerminal(page, 'windows')
  await page.evaluate(() => {
    const reads: ((text: string) => void)[] = []
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        readText: () => new Promise<string>((resolve) => reads.push(resolve)),
      },
    })
    Object.assign(window, { reads })
  })
  const finish = (index: number, text: string) =>
    page.evaluate(
      ({ index, text }) =>
        (window as unknown as { reads: ((text: string) => void)[] }).reads[
          index
        ]!(text),
      { index, text },
    )
  for (let count = 0; count < 2; count++) {
    await page.locator('.xterm-screen').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Paste' }).click()
    await expect(input).toBeFocused()
  }
  await finish(0, 'one\ntwo')
  const dialog = page.getByRole('dialog', { name: 'Paste more than one line?' })
  await expect(dialog).toBeVisible()
  // The second paste waits behind the question with more than 1 MiB, so
  // the queue drops both pastes.
  await finish(1, 'x'.repeat(1024 * 1024 + 1))
  await expect(dialog).toHaveCount(0)
  await expect(input).toBeFocused()
  await page.keyboard.type('a')
  await expect.poll(() => writes(page)).toEqual(['a'])
})

// C0 controls (ESC, BEL), DEL, C1 (NEL) and HT, which each filter keeps.
const controls = 'a\x1b[31mb\x07c\x7fd\u0085e\tf'
const filtered = {
  windows: 'a[31mbcde\tf',
  linux: 'a\u241b[31mb\u2407cd\ufffde\tf',
  macos: controls,
}

for (const platform of ['windows', 'linux', 'macos'] as const)
  test(`a paste on ${platform} goes through the filter of its system, with and without bracketed paste`, async ({
    page,
  }) => {
    await openTerminal(page, platform)
    await paste(page, controls)
    await expect.poll(() => writes(page)).toEqual([filtered[platform]])
    await page.evaluate(() => window.terminalOutput!('\x1b[?2004h'))
    await paste(page, controls)
    // xterm.js shows ESC as U+241B in a bracketed paste of macOS.
    const bracketed =
      platform === 'macos'
        ? controls.replace('\x1b', '\u241b')
        : filtered[platform]
    await expect
      .poll(() => writes(page))
      .toEqual([filtered[platform], `\x1b[200~${bracketed}\x1b[201~`])
  })

test('a paste of PRIMARY on Linux goes through the filter of VTE', async ({
  page,
}) => {
  await openTerminal(page, 'linux')
  await page.evaluate(() => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      value: {
        invoke: async (command: string, { primary }: { primary: boolean }) => {
          if (command !== 'read_terminal_selection' || !primary)
            throw Error(command)
          return 'echo \x1b[2Jhi'
        },
      },
    })
  })
  await page.locator('.xterm-screen').click({ button: 'middle' })
  await expect.poll(() => writes(page)).toEqual(['echo \u241b[2Jhi'])
})

for (const platform of ['windows', 'linux'] as const)
  test(`a drop of paths on ${platform} goes through the same filter`, async ({
    page,
  }) => {
    await openTerminal(page, platform)
    await page.evaluate(
      (event) =>
        document
          .querySelector('.xterm-helper-textarea:focus')!
          .closest('[data-drop-zone]')!
          .dispatchEvent(new CustomEvent(event, { detail: "'/tmp/a\x1bb' " })),
      'vvorkflow:paste-paths',
    )
    await expect
      .poll(() => writes(page))
      .toEqual([platform === 'windows' ? "'/tmp/ab' " : "'/tmp/a\u241bb' "])
  })
