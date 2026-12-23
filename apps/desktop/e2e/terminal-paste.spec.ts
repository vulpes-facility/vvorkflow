import { expect, test } from '@playwright/test'

for (const reader of [false, true]) {
  test(`paste commits the syllable before the clipboard text (reader ${reader})`, async ({
    page,
    browserName,
  }) => {
    const windows = browserName === 'chromium'
    const story = reader ? 'terminal-screen-reader' : 'terminal'
    const platform = windows ? 'windows' : 'macos'
    await page.goto(
      `/iframe.html?id=screens-workbench--${story}&viewMode=story&globals=a11y.manual:!true&args=platform:${platform}`,
    )
    const input = page.getByRole('textbox', { name: 'Terminal input' })
    await input.focus()
    await page.evaluate(() => {
      window.terminalInput = []
      Object.defineProperty(navigator, 'clipboard', {
        value: { readText: async () => 'one\ntwo' },
      })
      window.addEventListener(
        'paste',
        (event) => {
          const data = new DataTransfer()
          data.setData('text/plain', 'one\ntwo')
          Object.defineProperty(event, 'clipboardData', { value: data })
          event.preventDefault()
        },
        true,
      )
    })
    const client = windows
      ? await page.context().newCDPSession(page)
      : undefined
    const sent = () => page.evaluate(() => window.terminalInput!.join(''))
    const keys = windows
      ? process.platform === 'win32'
        ? ['Control+v', 'Control+Shift+v', 'Shift+Insert', 'right']
        : ['paste', 'right']
      : [process.platform === 'darwin' ? 'Meta+v' : 'paste']
    let expected = ''
    for (const key of keys) {
      if (client) {
        await client.send('Input.imeSetComposition', {
          text: '한',
          selectionStart: 1,
          selectionEnd: 1,
        })
      } else await page.keyboard.insertText('한')
      await expect(page.locator('.composition-view.active')).toContainText('한')
      if (key === 'right') {
        await page.locator('.xterm-screen').click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Paste' }).click()
      } else if (key !== 'paste') {
        await page.keyboard.press(key)
      } else {
        // A different host has different shortcuts. Check the WebView
        // paste handler alone on that host.
        await input.dispatchEvent('paste', {
          bubbles: true,
          cancelable: true,
        })
      }
      // Windows asks before a paste of lines with no bracketed paste.
      if (windows)
        await page
          .getByRole('dialog', { name: 'Paste more than one line?' })
          .getByRole('button', { name: 'Paste' })
          .click()
      await expect(input).toBeFocused()
      expected += '한one\rtwo'
      await expect.poll(sent).toBe(expected)
      await expect(page.locator('.composition-view.active')).toHaveCount(0)
      await page.keyboard.press('Enter')
      await page.keyboard.type('a')
      expected += '\ra'
      await expect.poll(sent).toBe(expected)
    }
  })
}
