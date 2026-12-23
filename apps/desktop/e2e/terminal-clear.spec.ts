import { expect, test } from '@playwright/test'

for (const platform of ['macos', 'windows', 'linux'] as const) {
  const story = (name: string) =>
    `/iframe.html?id=screens-workbench--${name}&viewMode=story&globals=a11y.manual:!true&args=platform:${platform}`

  test(`clear the terminal and keep the current prompt (${platform})`, async ({
    page,
  }) => {
    await page.goto(story('terminal-screen-reader'))
    const input = page.getByRole('textbox', { name: 'Terminal input' })
    await input.focus()
    const rows = page.locator('.xterm-accessibility-tree')
    await expect(rows).toContainText('scratch.md')
    if (platform === 'linux') {
      await input.press('Shift+F10')
      await page.getByRole('menuitem', { name: 'Select all' }).click()
      await page.locator('.xterm-screen').click({ button: 'right' })
      await expect(page.getByRole('menuitem', { name: 'Copy' })).toBeEnabled()
      await page.getByRole('menuitem', { name: 'Clear terminal' }).click()
    } else {
      await input.press(platform === 'macos' ? 'Meta+k' : 'Control+Shift+k')
    }
    await expect(rows).not.toContainText('scratch.md')
    await expect(rows).toHaveText('❯')
    if (platform === 'linux') {
      await input.press('Shift+F10')
      await expect(page.getByRole('menuitem', { name: 'Copy' })).toBeDisabled()
    }
    expect(await page.evaluate(() => window.terminalInput ?? [])).toEqual([])
  })

  test(`the palette clears the active terminal after taking focus (${platform})`, async ({
    page,
  }) => {
    await page.goto(story('terminal-screen-reader'))
    const rows = page.locator('.xterm-accessibility-tree')
    await expect(rows).toContainText('scratch.md')
    const input = page.getByRole('textbox', { name: 'Terminal input' })
    await input.press(platform === 'macos' ? 'Meta+Shift+p' : 'Control+Shift+p')
    const command = page.getByRole('combobox', { name: 'Command' })
    await expect(command).toBeFocused()
    await command.fill('Clear terminal')
    await expect(
      page.getByRole('option', { name: /^Clear terminal/ }),
    ).toBeVisible()
    await command.press('Enter')
    await expect(rows).toHaveText('❯')
    expect(await page.evaluate(() => window.terminalInput ?? [])).toEqual([])
  })

  test(`clear does not take delete line in a code editor (${platform})`, async ({
    page,
  }) => {
    await page.goto(story('files'))
    await page.getByRole('treeitem', { name: /^scratch\.md/ }).dblclick()
    const editor = page.getByRole('textbox', { name: 'scratch.md' })
    await expect(editor).toContainText('# Job queue')
    await editor.press('Control+Shift+k')
    await expect(editor).not.toContainText('# Job queue')
  })
}

test('Edit offers Clear terminal only for a live terminal', async ({
  page,
}) => {
  const edit = page.getByRole('menuitem', { name: 'Edit', exact: true })
  const clear = page.getByRole('menuitem', { name: /^Clear terminal/ })
  const story = (name: string) =>
    `/iframe.html?id=screens-workbench--${name}&viewMode=story&globals=a11y.manual:!true&args=platform:windows`
  await page.goto(story('files'))
  await edit.click()
  await expect(clear).toHaveAttribute('aria-disabled', 'true')
  await page.goto(story('terminal-screen-reader'))
  const rows = page.locator('.xterm-accessibility-tree')
  await expect(rows).toContainText('scratch.md')
  await edit.click()
  await clear.click()
  await expect(rows).toHaveText('❯')
})
