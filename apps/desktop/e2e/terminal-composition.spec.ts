import { expect, test } from '@playwright/test'

// Exercise Chromium's composition range and native edits, including several
// commits queued before the renderer can run a zero-delay timer. CDP starts at
// the browser boundary. It does not exercise the Windows IME itself.
for (const reader of [false, true]) {
  test(`Chromium commits input before the next key or blur (reader ${reader})`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'WebView2 uses Chromium.')
    const story = reader ? 'terminal-screen-reader' : 'terminal'
    await page.goto(
      `/iframe.html?id=screens-workbench--${story}&viewMode=story&globals=a11y.manual:!true&args=platform:windows`,
    )
    const input = page.getByRole('textbox', { name: 'Terminal input' })
    await input.focus()
    const client = await page.context().newCDPSession(page)
    const compose = (text: string) =>
      client.send('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      })
    const commit = (text: string) => client.send('Input.insertText', { text })
    const sent = () =>
      page.evaluate(() => (window.terminalInput ?? []).join(''))
    await compose('ㅎ')
    await expect(page.locator('.composition-view.active')).toContainText('ㅎ')
    await compose('')
    expect(await sent()).toBe('')
    let expected = ''
    for (const [key, text] of [
      ['Space', ' '],
      ['.', '.'],
      ['Enter', '\r'],
      ['Control+Shift+e', ''],
    ]) {
      await input.focus()
      // The final consonant moves into the next syllable. Use the committed
      // range, not the last preview. A repeated syllable is real input.
      await Promise.all([
        compose('핫'),
        commit('하'),
        compose('사'),
        commit('사'),
        compose('ㅅ'),
        compose('사'),
        commit('사'),
        page.keyboard.press(key),
      ])
      expected += '하사사' + text
      await expect.poll(sent).toBe(expected)
      if (!text) await expect(input).not.toBeFocused()
    }
    await input.focus()
    await compose('한')
    await page.getByRole('tab', { name: 'Search', exact: true }).click()
    await expect(input).not.toBeFocused()
    await expect.poll(sent).toBe(expected + '한')
    await input.focus()
    await page.keyboard.type('abc')
    await page.keyboard.press('Enter')
    await expect.poll(sent).toBe(expected + '한abc\r')
  })
}

test('a burst of WebKit edits reaches the program in order before each key', async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName !== 'webkit',
    'The WebKit bridge edits one syllable at a time.',
  )
  await page.goto(
    '/iframe.html?id=screens-workbench--terminal&viewMode=story&globals=a11y.manual:!true&args=platform:macos',
  )
  const input = page.getByRole('textbox', { name: 'Terminal input' })
  await input.focus()
  let expected = ''
  for (const [key, end] of [
    ['Space', ' '],
    ['.', '.'],
    ['Enter', '\r'],
    ['Meta+Shift+e', ''],
  ]) {
    await Promise.all([
      ...Array.from('한글도도', (letter) => page.keyboard.insertText(letter)),
      page.keyboard.press(key),
    ])
    expected += '한글도도' + end
    await expect
      .poll(() => page.evaluate(() => window.terminalInput?.join('')))
      .toBe(expected)
  }
})

test('the IME follows the cursor when a program redraws its prompt', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'CDP requires Chromium.')
  await page.goto(
    '/iframe.html?id=screens-workbench--terminal-sizes&viewMode=story&globals=a11y.manual:!true&args=platform:windows',
  )
  const input = page.getByRole('textbox', { name: 'Terminal input' })
  await input.focus()
  await expect(page.locator('.xterm-accessibility-tree')).toContainText('A')
  await page.evaluate(() => window.terminalOutput!('\x1b[21;1H> '))
  const client = await page.context().newCDPSession(page)
  await client.send('Input.imeSetComposition', {
    text: '한',
    selectionStart: 1,
    selectionEnd: 1,
  })
  const view = page.locator('.composition-view.active')
  const anchor = await input.boundingBox()
  const screen = await page.locator('.xterm-screen').boundingBox()
  const [cols, rows] = await page.evaluate(() => window.sizeRequests!.at(-1)!)
  expect(anchor!.x).toBeCloseTo(screen!.x + (screen!.width * 2) / cols, 0)
  expect(anchor!.y).toBeCloseTo(screen!.y + (screen!.height * 20) / rows, 0)
  await expect(view).toBeVisible()
  await page.evaluate(() => window.terminalOutput!('\x1b[22;1H> 한'))
  await expect
    .poll(async () => (await view.boundingBox())!.y)
    .toBeGreaterThan(anchor!.y)
  expect((await input.boundingBox())!.y).toBe((await view.boundingBox())!.y)
})

test('the first focus and the return to a terminal put the IME at the cursor', async ({
  page,
}) => {
  // The workbench can give a newly mounted tab focus as soon as its
  // input exists. A later boundingBox would miss the offscreen frame.
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      const input = document.querySelector<HTMLTextAreaElement>(
        '.xterm-helper-textarea[data-tab-focus]',
      )
      if (!input) return
      observer.disconnect()
      input.addEventListener('focusin', () => {
        const box = input.getBoundingClientRect()
        const screen = input
          .closest('.xterm')!
          .querySelector('.xterm-screen')!
          .getBoundingClientRect()
        input.dataset.focusCell = JSON.stringify([
          box.x - screen.x,
          box.y - screen.y,
          box.width,
          box.height,
        ])
      })
      input.focus({ preventScroll: true })
    })
    observer.observe(document, { childList: true, subtree: true })
  })
  await page.goto(
    '/iframe.html?id=screens-workbench--terminal-sizes&viewMode=story&globals=a11y.manual:!true&args=platform:windows',
  )
  const input = page.getByRole('textbox', { name: 'Terminal input' })
  await expect(input).toBeFocused()
  const cell = () =>
    input.evaluate((el) => JSON.parse(el.dataset.focusCell!) as number[])
  const [x, y, width, height] = await cell()
  expect([x, y]).toEqual([0, 0])
  expect(width).toBeGreaterThan(0)
  expect(height).toBeGreaterThan(0)
  await expect(page.locator('.xterm-accessibility-tree')).toContainText('A')
  await page.getByRole('tab', { name: 'Explorer', exact: true }).focus()
  await page.evaluate(() => window.terminalOutput!('\x1b[10;5H'))
  await input.focus()
  const [left, top, w, h] = await cell()
  expect(Math.round(left / w)).toBe(4)
  expect(Math.round(top / h)).toBe(9)
})
