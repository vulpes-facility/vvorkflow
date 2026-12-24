import { type CDPSession, expect, test, type Page } from '@playwright/test'

declare global {
  interface Window {
    terminalInput?: string[]
    /** The compositions that the browser ended, for the tests. */
    compositionEnds?: number
  }
}

// The Korean IME of the Android app (docs/architecture/android.md): a soft
// keyboard composes each syllable, and the syllable reaches the PC once,
// before a key of the toolbar, and in a save. CDP gives Chromium the
// composition at the browser boundary, as Android System WebView gets it
// from the IME; the emulator check of the app covers Gboard itself.
const story = (name: string) =>
  `/iframe.html?id=screens-android--${name}&viewMode=story&globals=a11y.manual:!true`

const sent = (page: Page) =>
  page.evaluate(() => (window.terminalInput ?? []).join(''))

async function composer(page: Page) {
  const client: CDPSession = await page.context().newCDPSession(page)
  // A key of the soft keyboard: the IME processes it (keyCode 229).
  const key = (type: 'rawKeyDown' | 'keyUp') =>
    client.send('Input.dispatchKeyEvent', {
      type,
      windowsVirtualKeyCode: 229,
      key: 'Unidentified',
    })
  return {
    compose: (text: string) =>
      client.send('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      }),
    commit: (text: string) => client.send('Input.insertText', { text }),
    down: () => key('rawKeyDown'),
    up: () => key('keyUp'),
  }
}

/** Lets the zero-delay timers of the page run, such as those of xterm. */
const afterTimers = (page: Page) =>
  page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 20)))

/**
 * Waits until the program of the terminal gets focus reports, which it asks
 * for (DECSET 1004), and then forgets its input, with the focus in the
 * terminal.
 */
async function focusReports(page: Page) {
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('pnpm test')
  const input = page.getByRole('textbox', { name: 'Terminal input' })
  await input.focus()
  await input.blur()
  await input.focus()
  await expect
    .poll(async () => (await sent(page)).endsWith('\x1b[O\x1b[I'))
    .toBe(true)
  await page.evaluate(() => (window.terminalInput = []))
}

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'Android System WebView is Chromium.')
})

for (const [label, key] of [
  ['Enter', '\r'],
  ['Tab', '\t'],
  ['Ctrl+C', '\x03'],
  ['Esc', '\x1b'],
] as const)
  test(`a key of the toolbar, ${label}, sends the syllable of the open composition first and ends the composition`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(story('terminal'))
    const input = page.getByRole('textbox', { name: 'Terminal input' })
    await focusReports(page)
    const { compose, commit, down, up } = await composer(page)
    await compose('하')
    await compose('한')
    const composition = page.locator('.composition-view.active')
    await expect(composition).toContainText('한')
    expect(await sent(page)).toBe('')
    // The browser tells the IME of each composition that it ends.
    await page.evaluate(() => {
      window.compositionEnds = 0
      window.addEventListener(
        'compositionend',
        () => (window.compositionEnds! += 1),
        true,
      )
    })
    await page.getByRole('button', { name: label, exact: true }).click()
    // The syllable comes once before the key, and the program gets no focus
    // report of the end of the composition.
    await expect.poll(() => sent(page)).toBe('한' + key)
    // The browser ended the composition, so the IME starts the next syllable
    // with no composition and does not commit this one again.
    expect(await page.evaluate(() => window.compositionEnds)).toBe(1)
    await expect(composition).toHaveCount(0)
    await expect(input).toBeFocused()
    // Gboard then inserts a space with no composition, and Android can
    // deliver the insert after xterm's timer of that key has run.
    await down()
    await afterTimers(page)
    await commit(' ')
    await up()
    await expect.poll(() => sent(page)).toBe('한' + key + ' ')
    // A compositionend that comes late ends nothing.
    await input.evaluate((textarea) =>
      textarea.dispatchEvent(
        new CompositionEvent('compositionend', { data: '한' }),
      ),
    )
    // The next syllable starts a new composition, and the next space comes
    // before xterm's timer: no syllable or space comes twice.
    await compose('ㄱ')
    await compose('가')
    await commit('가')
    await Promise.all([down(), commit(' ')])
    await up()
    const typed = '한' + key + ' 가 '
    await expect.poll(() => sent(page)).toBe(typed)
    await afterTimers(page)
    expect(await sent(page)).toBe(typed)
  })

test('an update of the IME after a key of the toolbar starts a composition at the caret', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(story('terminal'))
  const input = page.getByRole('textbox', { name: 'Terminal input' })
  await focusReports(page)
  const { compose, down, up } = await composer(page)
  await compose('한')
  await page.getByRole('button', { name: 'Enter', exact: true }).click()
  await expect.poll(() => sent(page)).toBe('한\r')
  // An IME that keeps its composition after the commit holds 한 before the
  // caret, and updates that composition with no compositionstart. Without
  // a composition, xterm sends each jamo as a change of the textarea.
  await input.evaluate((textarea: HTMLTextAreaElement) => {
    textarea.value = '한'
    textarea.setSelectionRange(1, 1)
  })
  for (const text of ['한ㄱ', '한가']) {
    await down()
    await input.evaluate((textarea: HTMLTextAreaElement, data) => {
      textarea.dispatchEvent(
        new CompositionEvent('compositionupdate', { data }),
      )
      textarea.setRangeText(data, 0, textarea.value.length, 'end')
      textarea.dispatchEvent(
        new InputEvent('input', {
          inputType: 'insertCompositionText',
          data,
          isComposing: true,
          bubbles: true,
        }),
      )
    }, text)
    await afterTimers(page)
    await up()
  }
  await expect(page.locator('.composition-view.active')).toContainText('가')
  await input.evaluate((textarea) =>
    textarea.dispatchEvent(
      new CompositionEvent('compositionend', { data: '한가' }),
    ),
  )
  await expect.poll(() => sent(page)).toBe('한\r가')
  await afterTimers(page)
  expect(await sent(page)).toBe('한\r가')
})

test('a terminal keeps the IME open and discards an offline composition before the next key', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(story('files'))
  await page.getByRole('button', { name: 'Terminal', exact: true }).click()
  await page.getByRole('button', { name: /\/atlas-api$/ }).click()
  const input = page.getByRole('textbox', { name: 'Terminal input' })
  await input.focus()
  const writes = () => page.evaluate(() => window.phoneLink!.inputs)
  const before = await writes()
  await page.evaluate(() => {
    window.phoneLink!.unreachable = Infinity
    window.phoneLink!.close()
  })
  const note = page.getByText('Reconnecting…')
  await expect(note).toBeVisible()
  await expect(input).toBeFocused()
  await expect(input).toBeEditable()
  const { compose } = await composer(page)
  await compose('한')
  const composition = page.locator('.composition-view.active')
  await expect(composition).toContainText('한')
  expect(await writes()).toEqual(before)
  await page.evaluate(() => {
    window.phoneLink!.unreachable = 0
  })
  await expect(note).toHaveCount(0)
  await expect(composition).toHaveCount(0)
  await expect(input).toBeFocused()
  await page.keyboard.type('x')
  await expect.poll(writes).toEqual([...before, 'x'])
})

test('a terminal of a PC on Windows takes no win32 input mode from the soft keyboard', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(story('terminal-windows'))
  await focusReports(page)
  // The shell asked for win32 input records (DECSET 9001); the phone still
  // sends the text of the keys.
  await page.keyboard.type('ls')
  await page.getByRole('button', { name: 'Enter', exact: true }).click()
  await expect.poll(() => sent(page)).toBe('ls\r')
})

for (const [name, userAgent] of [
  ['a contenteditable', undefined],
  // CodeMirror takes the IME through EditContext on Android.
  [
    'EditContext',
    'Mozilla/5.0 (Linux; Android 17; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
  ],
] as const)
  test.describe(name, () => {
    if (userAgent) test.use({ userAgent })
    test(`Save during a composition saves the syllable (${name})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(story('editor'))
      const text = page.getByRole('textbox', { name: 'job-queue.ts' })
      await expect(text).toBeVisible()
      await text.click()
      await page.keyboard.press('ControlOrMeta+End')
      const { compose } = await composer(page)
      await compose('하')
      await compose('한')
      // The press on Save takes the focus from the editor, which ends the
      // composition before the click: the save has the text that the
      // keyboard delivered.
      const save = page.getByRole('button', { name: 'Save' })
      await expect(save).toBeEnabled()
      await save.click()
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              // The saves of the sample PC (`fixtures/android.ts`).
              (
                window as unknown as { phoneLink: { written: string[] } }
              ).phoneLink.written.at(-1) ?? '',
          ),
        )
        .toMatch(/한$/)
      await expect(page.getByText('Unsaved changes')).toHaveCount(0)
    })
  })
