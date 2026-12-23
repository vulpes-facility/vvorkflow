import { type CDPSession, expect, test, type Page } from '@playwright/test'

declare global {
  interface Window {
    terminalInput?: string[]
  }
}

// The Korean IME of the Android app (docs/architecture/android.md): a soft
// keyboard composes each syllable, and the syllable reaches the PC before a
// key of the toolbar and in a save. CDP gives Chromium the composition at
// the browser boundary, as Android System WebView gets it from the IME.
const story = (name: string) =>
  `/iframe.html?id=screens-android--${name}&viewMode=story&globals=a11y.manual:!true`

const sent = (page: Page) =>
  page.evaluate(() => (window.terminalInput ?? []).join(''))

async function composer(page: Page) {
  const client: CDPSession = await page.context().newCDPSession(page)
  return (text: string) =>
    client.send('Input.imeSetComposition', {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    })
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
  test(`a key of the toolbar, ${label}, sends the syllable of the open composition first`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(story('terminal'))
    const input = page.getByRole('textbox', { name: 'Terminal input' })
    await input.focus()
    const compose = await composer(page)
    await compose('하')
    await compose('한')
    await expect(page.locator('.composition-view.active')).toContainText('한')
    expect(await sent(page)).toBe('')
    await page.getByRole('button', { name: label, exact: true }).click()
    await expect.poll(() => sent(page)).toBe('한' + key)
    // The toolbar keeps the focus in the terminal for the next syllable.
    await expect(input).toBeFocused()
  })

test('a terminal of a PC on Windows takes no win32 input mode from the soft keyboard', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(story('terminal-windows'))
  const input = page.getByRole('textbox', { name: 'Terminal input' })
  await input.focus()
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
      await page.keyboard.press('Control+End')
      const compose = await composer(page)
      await compose('하')
      await compose('한')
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
