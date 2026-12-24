import { expect, test, type Page } from '@playwright/test'

const story = (id: string) =>
  '/iframe.html?id=screens-workbench--' +
  id +
  '&viewMode=story&globals=a11y.manual:!true'

async function select(page: Page, button: RegExp, option: string) {
  await page.getByRole('button', { name: button }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}

test('the open editor follows appearance changes and keeps its draft', async ({
  page,
}) => {
  await page.goto(story('files'))
  await page.getByRole('treeitem', { name: /^scratch\.md/ }).dblclick()
  const editor = page.getByRole('textbox', { name: 'scratch.md' })
  await editor.press('Home')
  await page.keyboard.insertText('draft text ')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page
    .getByRole('navigation', { name: 'Settings categories' })
    .getByRole('button', { name: 'Editor' })
    .click()
  const size = page.getByRole('textbox', { name: 'Editor font size' })
  await size.fill('33')
  await size.press('Enter')
  await expect(size).toHaveAttribute('aria-invalid', 'true')
  await expect(size).toHaveAccessibleDescription(
    /Enter a whole number from 10 to 32/,
  )
  await size.fill('18')
  await size.press('Enter')
  await expect(size).toHaveValue('18')
  await expect(size).not.toHaveAccessibleDescription(/Enter a whole number/)
  const family = page.getByRole('textbox', { name: 'Editor font family' })
  await family.fill('MissingTestFont')
  await family.press('Enter')
  await page.getByRole('switch', { name: 'Word wrap' }).click()
  await select(page, /^Show whitespace /, 'All')
  const width = page.getByRole('textbox', { name: 'Tab size' })
  await width.fill('6')
  await width.press('Enter')
  await page.getByRole('tab', { name: /^scratch\.md/ }).click()
  await expect(editor).toContainText('draft text')
  await expect(editor).toHaveCSS('font-size', '18px')
  await expect(editor).toHaveCSS('font-family', /MissingTestFont,.*monospace/)
  await expect(editor).toHaveCSS('tab-size', '6')
  await expect(editor).toHaveClass(/cm-lineWrapping/)
  await expect(editor.locator('.cm-highlightSpace').first()).toBeVisible()
  await page.getByRole('tab', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Reset Editor font size' }).click()
  await select(page, /^Show whitespace /, 'Selection')
  await page.getByRole('tab', { name: /^scratch\.md/ }).click()
  await expect(editor).toHaveCSS('font-size', '13px')
  await expect(editor.locator('.cm-highlightSpace')).toHaveCount(0)
  await editor.press('Home')
  await editor.press('Shift+End')
  await expect(editor.locator('.cm-highlightSpace').first()).toBeVisible()
})

test('workspace and project overrides can be set and cleared independently', async ({
  page,
}) => {
  await page.goto(story('settings-layers'))
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page
    .getByRole('navigation', { name: 'Settings categories' })
    .getByRole('button', { name: 'Editor' })
    .click()
  await page.getByText('Workspace and project word wrap').click()
  await select(page, /^Workspace vvorkflow word wrap /, 'On')
  await select(page, /^Project vvorkflow word wrap /, 'Off')
  await expect(
    page.getByRole('button', { name: 'Project vvorkflow word wrap Off' }),
  ).toBeVisible()
  await select(page, /^Project vvorkflow word wrap /, 'Inherit')
  await expect(
    page.getByRole('button', { name: 'Workspace vvorkflow word wrap On' }),
  ).toBeVisible()
})

test('terminal settings validate limits and reset to the token defaults', async ({
  page,
}) => {
  await page.goto(story('settings-terminal'))
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page
    .getByRole('navigation', { name: 'Settings categories' })
    .getByRole('button', { name: 'Terminal' })
    .click()
  for (const [label, bad, good] of [
    ['Terminal scrollback', '499', '500'],
    ['Terminal line height', '2.1', '1.25'],
    ['Terminal font size', '10.5', '16'],
    ['Terminal font family', 'x'.repeat(257), 'monospace'],
  ]) {
    const input = page.getByRole('textbox', { name: label })
    await input.fill(bad)
    await input.press('Enter')
    await expect(input).toHaveAttribute('aria-invalid', 'true')
    await input.fill(good)
    await input.press('Enter')
    await expect(input).toHaveAttribute('aria-invalid', 'false')
    await expect(input).toHaveValue(good)
    await page.getByRole('button', { name: 'Reset ' + label }).click()
    await expect(input).toHaveValue('')
  }
  await select(page, /^Terminal cursor style /, 'Bar')
  await expect(
    page.getByRole('button', { name: 'Terminal cursor style Bar' }),
  ).toBeVisible()
})
