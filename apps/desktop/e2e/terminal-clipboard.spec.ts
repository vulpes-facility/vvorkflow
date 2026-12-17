import { expect, test, type Page } from '@playwright/test'

declare global {
  interface Window {
    finishRead: (text: string) => void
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
    document.querySelector('.xterm-helper-textarea')!.addEventListener(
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
  return { copies, pastes, input, right, select, sent }
}

test('Windows copies a selection once, then Ctrl+C and Enter reach the shell', async ({
  page,
}) => {
  const { copies, pastes, select, right, sent } = await open(page)
  for (const action of [
    'Control+c',
    'Control+Shift+c',
    'Control+Insert',
    'Enter',
    'right',
  ]) {
    const count = copies.length
    await select()
    expect(copies).toHaveLength(count)
    if (action === 'right') await right()
    else await page.keyboard.press(action)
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
  await expect.poll(() => copies.length).toBe(6)
  await select()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  expect(await sent()).toBe('\x03\r\x1b')
})

test('Windows clipboard shortcuts precede commands and keep unbound control keys', async ({
  page,
}) => {
  const { pastes, input, sent } = await open(page)
  for (const key of ['Control+v', 'Control+Shift+v', 'Shift+Insert'])
    await page.keyboard.press(key)
  await expect.poll(() => pastes).toEqual(['native', 'native', 'native'])
  await page.keyboard.press('Control+Shift+j')
  await page.keyboard.press('Alt+v')
  await page.keyboard.press('Control+Alt+v')
  await expect.poll(sent).toBe('\n\x1bv\x1b\x16')
  await page.keyboard.press('Control+Shift+e')
  await expect(input).not.toBeFocused()
})

test('Windows respects bracketed paste, mouse reporting and the Shift override', async ({
  page,
}) => {
  const { pastes, right, sent } = await open(page)
  await page.locator('.xterm-screen').click({ button: 'middle' })
  expect(pastes).toEqual([])
  await right()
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
  await expect.poll(sent).toBe(before + '\x1b[200~one\rtwo\x1b[201~')
  expect(pastes).toEqual(['read', 'read'])
})

test('a layout character and a composing IME keep control of their input', async ({
  page,
}) => {
  const { copies, pastes, input, right, sent } = await open(page)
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
  await client.send('Input.imeSetComposition', {
    text: '한',
    selectionStart: 1,
    selectionEnd: 1,
  })
  await page.keyboard.press('Control+Shift+e')
  await page.keyboard.press('Control+Shift+j')
  await page.keyboard.press('Control+v')
  await page.keyboard.press('Shift+Insert')
  await right()
  await expect(input).toBeFocused()
  await expect(page.locator('.composition-view.active')).toContainText('한')
  await client.send('Input.insertText', { text: '한' })
  await expect.poll(sent).toBe('@한')
  await page.keyboard.press('Enter')
  await expect.poll(sent).toBe('@한\r')
  expect(copies).toEqual([])
  expect(pastes).toEqual([])
})

test('a pending clipboard read cannot paste into a background terminal', async ({
  page,
}) => {
  const { input, right, sent } = await open(page)
  await page.evaluate(() => {
    navigator.clipboard.readText = () =>
      new Promise<string>((resolve) => {
        window.finishRead = resolve
      })
  })
  await right()
  await page.getByRole('tab', { name: 'Search', exact: true }).click()
  await expect(input).not.toBeFocused()
  await page.evaluate(() => window.finishRead('late'))
  expect(await sent()).toBe('')
})
