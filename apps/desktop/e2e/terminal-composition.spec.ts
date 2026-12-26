import { type CDPSession, expect, test } from '@playwright/test'

type Edit = string | { commit: string }

// One key of the Windows Korean IME as Chromium's TSF bridge delivers it: a
// Process keydown, the IME edits of that key back to back, and the keyup.
// A string is the composition, and `commit` is text that the IME inserts.
async function imeKey(client: CDPSession, code: string, ...edits: Edit[]) {
  await Promise.all([
    client.send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      windowsVirtualKeyCode: 229,
      key: 'Process',
      code,
    }),
    ...edits.map((edit) =>
      typeof edit === 'string'
        ? client.send('Input.imeSetComposition', {
            text: edit,
            selectionStart: edit.length,
            selectionEnd: edit.length,
          })
        : client.send('Input.insertText', { text: edit.commit }),
    ),
  ])
  await client.send('Input.dispatchKeyEvent', { type: 'keyUp', code })
}

// 상관없어: each consonant that cannot join a syllable ends it.
const SANGGWANEOPSEO: [string, ...Edit[]][] = [
  ['KeyT', 'ㅅ'],
  ['KeyK', '사'],
  ['KeyD', '상'],
  ['KeyR', { commit: '상' }, 'ㄱ'],
  ['KeyH', '고'],
  ['KeyK', '과'],
  ['KeyS', '관'],
  ['KeyD', { commit: '관' }, 'ㅇ'],
  ['KeyJ', '어'],
  ['KeyQ', '업'],
  ['KeyT', '없'],
  ['KeyD', { commit: '없' }, 'ㅇ'],
  ['KeyJ', '어'],
]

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
      ['Control+c', '\x03'],
      ['Control+c', '\x03'],
      ['Control+2', '\x00'],
      ['Control+2', '\x00'],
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

  test(`each syllable reaches the program whole after the IME moves the input caret back (reader ${reader})`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'CDP requires Chromium.')
    const story = reader ? 'terminal-screen-reader' : 'terminal'
    await page.goto(
      `/iframe.html?id=screens-workbench--${story}&viewMode=story&globals=a11y.manual:!true&args=platform:windows`,
    )
    const input = page.getByRole('textbox', { name: 'Terminal input' })
    await input.focus()
    const client = await page.context().newCDPSession(page)
    await imeKey(client, 'KeyR', 'ㄱ')
    await imeKey(client, 'KeyK', '가')
    await imeKey(client, 'KeyS', { commit: '가' }, 'ㄴ')
    await imeKey(client, 'KeyK', '나')
    // The IME ends the syllable on a navigation key that it takes, and the
    // caret of the input moves back one character, because xterm leaves a
    // Process key to the browser. xterm.js 6.0 then took each syllable from
    // the end of the input and sent ㄱㅇㅇ for 상관없어.
    await imeKey(client, 'ArrowLeft', { commit: '나' })
    await input.evaluate((element: HTMLTextAreaElement) =>
      element.setSelectionRange(1, 1),
    )
    for (const [code, ...edits] of SANGGWANEOPSEO)
      await imeKey(client, code, ...edits)
    // The IME ends the last syllable before the key that it leaves.
    await client.send('Input.insertText', { text: '어' })
    await page.keyboard.press('Enter')
    await expect
      .poll(() => page.evaluate(() => (window.terminalInput ?? []).join('')))
      .toBe('가나상관없어\r')
  })

  test(`a character that ends a syllable without its own key reaches the program (reader ${reader})`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'CDP requires Chromium.')
    const story = reader ? 'terminal-screen-reader' : 'terminal'
    await page.goto(
      `/iframe.html?id=screens-workbench--${story}&viewMode=story&globals=a11y.manual:!true&args=platform:windows`,
    )
    await page.getByRole('textbox', { name: 'Terminal input' }).focus()
    const client = await page.context().newCDPSession(page)
    // The IME takes the key, ends the syllable, and then inserts the
    // character of the key outside a composition while the key is down.
    await imeKey(client, 'KeyR', 'ㄱ')
    await imeKey(client, 'KeyK', '가')
    await imeKey(client, 'Period', { commit: '가' }, { commit: '.' })
    await imeKey(client, 'KeyS', 'ㄴ')
    await imeKey(client, 'KeyK', '나')
    await imeKey(client, 'Digit1', { commit: '나' }, { commit: '1' })
    await page.keyboard.press('Enter')
    await expect
      .poll(() => page.evaluate(() => (window.terminalInput ?? []).join('')))
      .toBe('가.나1\r')
  })
}

// While a press on a tab or a drag of dockview runs, dockview turns off the
// selection of the page: `user-select: none` on the root and a refused
// `selectstart`. The IME still edits the input of the terminal then, and
// each syllable reaches the program once.
for (const state of [
  'a held drag of a tab',
  'user-select none on the root',
  'a refused selectstart',
] as const) {
  test(`each syllable reaches the program once during ${state}`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'CDP requires Chromium.')
    await page.goto(
      '/iframe.html?id=screens-workbench--terminal&viewMode=story&globals=a11y.manual:!true&args=platform:windows',
    )
    const input = page.getByRole('textbox', { name: 'Terminal input' })
    await input.focus()
    if (state === 'a held drag of a tab') {
      const box = (await page
        .locator('.dv-active-group [role="tab"][aria-selected="true"]')
        .boundingBox())!
      const x = box.x + box.width / 2
      const y = box.y + box.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 40, y + 2, { steps: 8 })
    } else
      await page.evaluate((refused) => {
        if (refused)
          document.addEventListener('selectstart', (event) =>
            event.preventDefault(),
          )
        else document.documentElement.style.setProperty('user-select', 'none')
      }, state === 'a refused selectstart')
    const shield = await page.evaluate(() =>
      document.documentElement.style.getPropertyValue('user-select'),
    )
    // The press on the tab gives the focus to the terminal; the keys go on
    // there, as the user goes on typing.
    await input.focus()
    const client = await page.context().newCDPSession(page)
    for (const [code, ...edits] of SANGGWANEOPSEO)
      await imeKey(client, code, ...edits)
    await client.send('Input.insertText', { text: '어' })
    await client.send('Input.insertText', { text: ' ' })
    const sent = () =>
      page.evaluate(() => (window.terminalInput ?? []).join(''))
    await expect
      .poll(sent, { message: `the shield of the page is "${shield}"` })
      .toBe('상관없어 ')
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(await sent()).toBe('상관없어 ')
    if (state === 'a held drag of a tab') await page.mouse.up()
  })
}

// A press on the empty part of the tab strip gives the focus to the content
// of the active tab, as a press on a tab does: the terminal that has the
// focus keeps it, and with it the composition of the IME
// (docs/architecture/workbench.md, "Untitled files").
test('a press on the empty part of the tab strip keeps a composition of the IME in the terminal', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'CDP requires Chromium.')
  await page.goto(
    '/iframe.html?id=screens-workbench--terminal&viewMode=story&globals=a11y.manual:!true&args=platform:windows',
  )
  const input = page.getByRole('textbox', { name: 'Terminal input' })
  await input.focus()
  const client = await page.context().newCDPSession(page)
  await imeKey(client, 'KeyG', 'ㅎ')
  await imeKey(client, 'KeyK', '하')
  const empty = (await page
    .locator('.dv-active-group .dv-void-container')
    .boundingBox())!
  await page.mouse.click(empty.x + empty.width / 2, empty.y + empty.height / 2)
  await expect(input).toBeFocused()
  await imeKey(client, 'KeyS', '한')
  await imeKey(client, 'KeyR', { commit: '한' }, 'ㄱ')
  await imeKey(client, 'KeyM', '그')
  await imeKey(client, 'KeyF', '글')
  await client.send('Input.insertText', { text: '글' })
  await expect
    .poll(() => page.evaluate(() => (window.terminalInput ?? []).join('')))
    .toBe('한글')
})

test('an insert of the IME after a focus loss that took the keyup reaches the program once', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'CDP requires Chromium.')
  await page.goto(
    '/iframe.html?id=screens-workbench--terminal&viewMode=story&globals=a11y.manual:!true&args=platform:windows',
  )
  const input = page.getByRole('textbox', { name: 'Terminal input' })
  await input.focus()
  const client = await page.context().newCDPSession(page)
  // The key of the IME is down when the focus leaves, so its keyup goes to
  // another element, and the IME then inserts text with no key of its own,
  // as the emoji panel does.
  await client.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    windowsVirtualKeyCode: 229,
    key: 'Process',
    code: 'Space',
  })
  await input.blur()
  await input.focus()
  await client.send('Input.insertText', { text: '한' })
  await expect
    .poll(() => page.evaluate(() => (window.terminalInput ?? []).join('')))
    .toBe('한')
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 20)))
  expect(await page.evaluate(() => (window.terminalInput ?? []).join(''))).toBe(
    '한',
  )
})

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

// The browser turns the IME off for a key while the page reports a focus that
// is not editable, and a busy page gets such a key later. CDP queues the press
// and the IME edits in order, as a busy renderer gets them. A tab that keeps
// the focus loses the edits.
for (const opened of [true, false])
  test(`a press on a terminal tab gives its terminal the keys that follow (open ${opened})`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'CDP requires Chromium.')
    await page.goto(
      '/iframe.html?id=screens-workbench--terminal&viewMode=story&globals=a11y.manual:!true&args=platform:windows',
    )
    const shell = page.getByRole('tab', { name: /^zsh feat\/terminal-tabs/ })
    const agent = page.getByRole('tab', { name: /^codex feat\/explorer/ })
    if (opened) {
      // Show the agent once, so that its terminal stays open while hidden.
      await agent.click()
      await expect(
        page.locator('.xterm-screen').filter({ visible: true }),
      ).toHaveCount(1)
      await shell.click()
    }
    const input = page
      .getByRole('textbox', { name: 'Terminal input' })
      .filter({ visible: true })
    await input.focus()
    await page.evaluate(() => {
      window.terminalInput = []
    })
    const client = await page.context().newCDPSession(page)
    const box = (await agent.boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    const mouse = (type: 'mousePressed' | 'mouseReleased') =>
      client.send('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        button: 'left',
        clickCount: 1,
      })
    const compose = (text: string) =>
      client.send('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      })
    const commit = (text: string) => client.send('Input.insertText', { text })
    const key = (type: 'keyDown' | 'keyUp') =>
      client.send('Input.dispatchKeyEvent', {
        type,
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
        ...(type === 'keyDown' ? { text: '\r' } : {}),
      })
    await Promise.all([
      mouse('mousePressed'),
      mouse('mouseReleased'),
      compose('ㅎ'),
      compose('하'),
      compose('한'),
      commit('한'),
      compose('ㄱ'),
      compose('그'),
      compose('글'),
      commit('글'),
      key('keyDown'),
      key('keyUp'),
    ])
    await expect(agent).toHaveAttribute('aria-selected', 'true')
    await expect(input).toBeFocused()
    await expect
      .poll(() => page.evaluate(() => (window.terminalInput ?? []).join('')))
      .toBe('한글\r')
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
