import { expect, test, type Page } from '@playwright/test'

declare global {
  interface Window {
    finishRead: (text: string) => void
    firstRead: (text: string) => void
    denyRead: () => void
    recordCopy: (text: string) => Promise<void>
    recordPaste: (source: string) => Promise<void>
  }
}

// WebView2 runs Chromium. Keep the host clipboard out of these checks.
test.skip(
  ({ browserName }) => browserName !== 'chromium',
  'Windows uses WebView2.',
)

async function open(page: Page) {
  const copies: string[] = []
  const pastes: string[] = []
  await page.exposeFunction('recordCopy', (text: string) => copies.push(text))
  await page.exposeFunction('recordPaste', (source: string) =>
    pastes.push(source),
  )
  await page.goto(
    '/iframe.html?id=screens-workbench--terminal-sizes&viewMode=story&globals=a11y.manual:!true&args=platform:windows',
  )
  const input = page.getByRole('textbox', { name: 'Terminal input' })
  await input.focus()
  await expect(page.locator('.xterm-accessibility-tree')).toContainText('A')
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: window.recordCopy,
        readText: async () => {
          await window.recordPaste('read')
          return 'one\ntwo'
        },
      },
    })
    window.addEventListener(
      'copy',
      (event) => {
        event.preventDefault()
        event.stopImmediatePropagation()
        void window.recordCopy('browser')
      },
      true,
    )
    window.addEventListener(
      'paste',
      (event) => {
        // Observe the native shortcut without reading the host clipboard.
        event.preventDefault()
        event.stopImmediatePropagation()
        void window.recordPaste('native')
      },
      true,
    )
    window.terminalInput = []
    return window.terminalOutput!('\x1b[2J\x1b[Hsample text')
  })
  const screen = page.locator('.xterm-screen')
  const point = await screen.boundingBox()
  if (!point) throw new Error('The terminal has no screen.')
  const select = async () => {
    await page.mouse.move(point.x + 1, point.y + 5)
    await page.mouse.down()
    await page.mouse.move(point.x + 80, point.y + 5, { steps: 6 })
    await page.mouse.up()
  }
  const right = () =>
    page.mouse.click(point.x + 8, point.y + 5, { button: 'right' })
  const sent = () => page.evaluate(() => window.terminalInput!.join(''))
  const paste = async () => {
    await page.getByRole('menuitem', { name: 'Paste' }).click()
    await expect(input).toBeFocused()
  }
  return { copies, pastes, input, right, paste, select, sent }
}

test('Windows copies a selection once, then Ctrl+C and Enter reach the shell', async ({
  page,
}) => {
  const { copies, pastes, select, sent } = await open(page)
  for (const action of [
    'Control+c',
    'Control+Shift+c',
    'Control+Insert',
    'Enter',
  ]) {
    const count = copies.length
    await select()
    expect(copies).toHaveLength(count)
    await page.keyboard.press(action)
    await expect.poll(() => copies.length).toBe(count + 1)
    expect(copies[count]).toMatch(/^sample/)
    await expect(page.locator('.xterm-selection > div')).toHaveCount(0)
  }
  expect(await sent()).toBe('')
  expect(pastes).toEqual([])
  await page.keyboard.press('Control+c')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Control+Shift+a')
  await page.keyboard.press('Control+c')
  await expect.poll(() => copies.length).toBe(5)
  await select()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  expect(await sent()).toBe('\x03\r\x1b')
})

test('Windows opens the menu without copying or pasting until the user chooses an action', async ({
  page,
}) => {
  const { copies, pastes, input, select, right, sent } = await open(page)
  const copy = page.getByRole('menuitem', { name: 'Copy' })
  await right()
  await expect(copy).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(input).toBeFocused()
  await select()
  await right()
  await expect(copy).toBeEnabled()
  expect(copies).toEqual([])
  expect(pastes).toEqual([])
  await copy.click()
  await expect(input).toBeFocused()
  await expect.poll(() => copies).toEqual([expect.stringMatching(/^sample/)])
  expect(await sent()).toBe('')
})

test('Windows clipboard shortcuts precede commands and keep unbound control keys', async ({
  page,
}) => {
  const { pastes, input, sent } = await open(page)
  for (const key of ['Control+v', 'Control+Shift+v', 'Shift+Insert'])
    await page.keyboard.press(key)
  // Native shortcuts depend on the host even for a Windows story.
  if (process.platform === 'win32')
    await expect.poll(() => pastes).toEqual(['native', 'native', 'native'])
  await expect(input).toBeFocused()
  expect(await sent()).toBe('')
  await page.keyboard.press('Control+Shift+j')
  if (process.platform === 'win32') await page.keyboard.press('Alt+v')
  await page.keyboard.press('Control+Alt+v')
  await expect
    .poll(sent)
    .toBe(process.platform === 'win32' ? '\n\x1bv\x1b\x16' : '\n\x1b\x16')
  await page.keyboard.press('Control+Shift+e')
  await expect(input).not.toBeFocused()
})

test('Windows respects bracketed paste, mouse reporting and the Shift override', async ({
  page,
}) => {
  const { pastes, right, paste, sent } = await open(page)
  await right()
  await page.getByRole('menuitem', { name: 'Paste' }).click()
  // Windows asks before a paste of lines with no bracketed paste.
  await page
    .getByRole('dialog', { name: 'Paste more than one line?' })
    .getByRole('button', { name: 'Paste' })
    .click()
  await expect.poll(sent).toBe('one\rtwo')
  await page.evaluate(() =>
    window.terminalOutput!('\x1b[?2004h\x1b[?1000h\x1b[?1006h'),
  )
  await right()
  await expect
    .poll(async () => (await sent()).replaceAll('\x1b', 'ESC'))
    .toMatch(/ESC\[<2;\d+;\d+MESC\[<2;\d+;\d+m$/)
  expect(pastes).toEqual(['read'])
  const before = await sent()
  await page.keyboard.down('Shift')
  await right()
  await page.keyboard.up('Shift')
  await paste()
  await expect.poll(sent).toBe(before + '\x1b[200~one\rtwo\x1b[201~')
  expect(pastes).toEqual(['read', 'read'])
})

test('a Windows middle click does not paste', async ({ page }) => {
  // Linux Chromium pastes PRIMARY even when the story uses Windows rules.
  test.skip(process.platform !== 'win32', 'The host handles middle click.')
  const { pastes, sent } = await open(page)
  await page.locator('.xterm-screen').click({ button: 'middle' })
  expect(pastes).toEqual([])
  expect(await sent()).toBe('')
})

test('a Windows layout character reaches the program once', async ({
  page,
}) => {
  test.skip(process.platform !== 'win32', 'Chromium uses the host layout.')
  const { sent } = await open(page)
  const client = await page.context().newCDPSession(page)
  const layoutKey = {
    modifiers: 3,
    windowsVirtualKeyCode: 81,
    code: 'KeyQ',
    key: '@',
  }
  await client.send('Input.dispatchKeyEvent', {
    ...layoutKey,
    type: 'keyDown',
    text: '@',
  })
  await client.send('Input.dispatchKeyEvent', { ...layoutKey, type: 'keyUp' })
  await expect.poll(sent).toBe('@')
})

test('a composing IME keeps control of its input', async ({ page }) => {
  const { copies, pastes, input, sent } = await open(page)
  const client = await page.context().newCDPSession(page)
  await client.send('Input.imeSetComposition', {
    text: '한',
    selectionStart: 1,
    selectionEnd: 1,
  })
  await page.keyboard.press('Control+Shift+e')
  await page.keyboard.press('Control+Shift+j')
  await expect(input).toBeFocused()
  await expect(page.locator('.composition-view.active')).toContainText('한')
  await client.send('Input.insertText', { text: '한' })
  await expect.poll(sent).toBe('한')
  await page.keyboard.press('Enter')
  await expect.poll(sent).toBe('한\r')
  expect(copies).toEqual([])
  expect(pastes).toEqual([])
})

async function delayedPaste(page: Page, syllable?: string) {
  const fixture = await open(page)
  await page.evaluate(() => {
    navigator.clipboard.readText = () =>
      new Promise<string>((resolve, reject) => {
        window.finishRead = resolve
        window.denyRead = reject
      })
  })
  if (syllable) {
    const client = await page.context().newCDPSession(page)
    await client.send('Input.imeSetComposition', {
      text: syllable,
      selectionStart: syllable.length,
      selectionEnd: syllable.length,
    })
    await client.detach()
  }
  await fixture.right()
  await fixture.paste()
  return fixture
}

test('a pending paste stays ahead of typing and Enter', async ({ page }) => {
  const { sent } = await delayedPaste(page)
  await page.keyboard.type('after')
  await page.keyboard.press('Enter')
  expect(await sent()).toBe('')
  await page.evaluate(() => window.finishRead('PASTE'))
  await expect.poll(sent).toBe('PASTEafter\r')
})

test('a pending paste leaves a later IME edit intact', async ({ page }) => {
  const { sent } = await delayedPaste(page, '글')
  const client = await page.context().newCDPSession(page)
  await expect.poll(sent).toBe('글')
  await client.send('Input.imeSetComposition', {
    text: 'ㅎ',
    selectionStart: 1,
    selectionEnd: 1,
  })
  await page.evaluate(() => window.finishRead('first'))
  await expect(page.locator('.composition-view.active')).toContainText('ㅎ')
  await client.send('Input.insertText', { text: '한' })
  await page.keyboard.press('Enter')
  await expect.poll(sent).toBe('글first한\r')
})

test('canceling a later IME edit releases a waiting paste', async ({
  page,
}) => {
  const { sent } = await delayedPaste(page)
  const client = await page.context().newCDPSession(page)
  await client.send('Input.imeSetComposition', {
    text: 'ㅎ',
    selectionStart: 1,
    selectionEnd: 1,
  })
  await page.evaluate(() => window.finishRead('first'))
  await client.send('Input.imeSetComposition', {
    text: '',
    selectionStart: 0,
    selectionEnd: 0,
  })
  await expect.poll(sent).toBe('first')
})

test('a failed clipboard read drops a queued Enter', async ({ page }) => {
  const { sent } = await delayedPaste(page)
  await page.keyboard.press('Enter')
  await page.evaluate(() => window.denyRead())
  await page.keyboard.type('new')
  expect(await sent()).toBe('new')
})

test('a pending clipboard read cannot resume after focus leaves and returns', async ({
  page,
}) => {
  const { input, sent } = await delayedPaste(page)
  await page.getByRole('tab', { name: 'Search', exact: true }).click()
  await expect(input).not.toBeFocused()
  await input.focus()
  await page.evaluate(() => window.finishRead('late'))
  expect(await sent()).toBe('')
})

test('a clipboard read that finishes in the terminal menu waits for focus to return', async ({
  page,
}) => {
  const { right, input, sent } = await delayedPaste(page)
  await page.keyboard.type('-')
  await right()
  await expect(page.getByRole('menu')).toBeFocused()
  await page.evaluate(() => window.finishRead('first'))
  expect(await sent()).toBe('')
  await page.keyboard.press('Escape')
  await expect(input).toBeFocused()
  await expect.poll(sent).toBe('first-')
})

test('two clipboard reads resolve in reverse but paste in click order', async ({
  page,
}) => {
  const { right, paste, sent } = await delayedPaste(page)
  await page.evaluate(() => {
    window.firstRead = window.finishRead
  })
  await page.keyboard.type('-')
  await right()
  await paste()
  await page.keyboard.press('Enter')
  await page.evaluate(() => window.finishRead('second'))
  expect(await sent()).toBe('')
  await page.evaluate(() => window.firstRead('first'))
  await expect.poll(sent).toBe('first-second\r')
})

test('a clipboard result over the waiting byte budget discards a queued Enter', async ({
  page,
}) => {
  const { right, paste, sent } = await delayedPaste(page)
  await page.evaluate(() => {
    window.firstRead = window.finishRead
  })
  await right()
  await paste()
  await page.keyboard.press('Enter')
  await page.evaluate(() => window.finishRead('한'.repeat(349526)))
  await page.evaluate(() => window.firstRead('old'))
  await page.keyboard.type('new')
  expect(await sent()).toBe('new')
})
