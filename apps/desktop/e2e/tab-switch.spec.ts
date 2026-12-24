import { expect, test, type Page } from '@playwright/test'
import { content, open, state } from './tab-strip.js'

// Next tab and Previous tab (docs/architecture/workbench.md, "Tabs"): the
// keys move in the order of the tab strip and wrap at both ends, from a
// terminal tab and from an editor tab, and the content of the new tab takes
// the keyboard focus. A terminal gives the keys to the workbench, and its
// program gets none of them.

/**
 * Command+Shift+] and Command+Shift+[ as WKWebView gives them: the key
 * without Shift (docs/architecture/workbench.md, "Keyboard"). The keyboard
 * of Playwright gives `}` and `{` there, as Chromium does, so the test sends
 * these keydowns itself.
 */
const wkWebView: Record<string, { key: string; code: string }> = {
  'Meta+Shift+]': { key: ']', code: 'BracketRight' },
  'Meta+Shift+[': { key: '[', code: 'BracketLeft' },
}

/** Presses a key, or sends the keydown and keyup of WKWebView for it. */
async function send(page: Page, key: string) {
  const sent = wkWebView[key]
  if (!sent) return page.keyboard.press(key)
  await page.evaluate((sent) => {
    const target = document.activeElement ?? document.body
    for (const type of ['keydown', 'keyup'])
      target.dispatchEvent(
        new KeyboardEvent(type, {
          ...sent,
          shiftKey: true,
          metaKey: true,
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      )
  }, sent)
}

/**
 * Presses each key, and checks after each one the selected tab, and that the
 * focus is in its content.
 */
async function press(page: Page, presses: [key: string, tab: string][]) {
  for (const [key, tab] of presses) {
    await send(page, key)
    await expect
      .poll(() => state(page), `${key} shows ${tab}`)
      .toMatchObject({ selected: tab, focus: content[tab] })
  }
}

test('on Windows, Ctrl+Tab and Ctrl+PageDown move to the next tab, and Ctrl+Shift+Tab and Ctrl+PageUp to the previous one, with wraps', async ({
  page,
}) => {
  await open(page, 'windows')
  await press(page, [
    // From a terminal, and from the editor.
    ['Control+Tab', 'status-bar.tsx'],
    ['Control+Tab', 'claude'],
    // After the last tab the first, and before the first the last.
    ['Control+Tab', 'Welcome'],
    ['Control+Shift+Tab', 'claude'],
    ['Control+PageDown', 'Welcome'],
    ['Control+PageUp', 'claude'],
    ['Control+PageUp', 'status-bar.tsx'],
    ['Control+PageUp', 'codex feat/explorer'],
  ])
  // The program of a terminal gets none of the keys, and the keys after a
  // move reach the new tab.
  expect(await page.evaluate(() => window.terminalInput)).toEqual([])
  await page.keyboard.type('ok')
  await expect
    .poll(() => page.evaluate(() => window.terminalInput?.join('')))
    .toBe('ok')
})

test('on macOS, Control+Tab and Command+Shift+] move to the next tab, and Control+Shift+Tab and Command+Shift+[ to the previous one, with wraps', async ({
  page,
}) => {
  await open(page, 'macos')
  await press(page, [
    ['Control+Tab', 'status-bar.tsx'],
    ['Meta+Shift+]', 'claude'],
    ['Control+PageDown', 'Welcome'],
    ['Meta+Shift+[', 'claude'],
    ['Control+Shift+Tab', 'status-bar.tsx'],
    ['Control+PageUp', 'codex feat/explorer'],
    ['Meta+Shift+[', 'Welcome'],
    ['Meta+Shift+]', 'codex feat/explorer'],
  ])
  expect(await page.evaluate(() => window.terminalInput)).toEqual([])
  await page.keyboard.type('ok')
  await expect
    .poll(() => page.evaluate(() => window.terminalInput?.join('')))
    .toBe('ok')
})

test('Next tab and Previous tab in the palette give the focus to the content of the tab when the palette closes', async ({
  page,
}) => {
  await open(page, 'windows')
  const run = async (name: string, tab: string) => {
    // A terminal gives Ctrl+Shift+P to the workbench.
    await page.keyboard.press('Control+Shift+P')
    const palette = page.getByRole('combobox')
    await expect(palette).toBeFocused()
    await palette.fill(name)
    await expect(
      page.getByRole('option', { name: new RegExp(`^${name}`) }),
    ).toHaveAttribute('aria-selected', 'true')
    await palette.press('Enter')
    await expect
      .poll(() => state(page), `${name} shows ${tab}`)
      .toMatchObject({ selected: tab, focus: content[tab] })
  }
  await run('Next tab', 'status-bar.tsx')
  await run('Previous tab', 'codex feat/explorer')
})
