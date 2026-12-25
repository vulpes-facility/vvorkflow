import { expect, test, type Page } from '@playwright/test'
import { content, mod, open } from './editor-helpers.js'

declare global {
  interface Window {
    terminalInput?: string[]
  }
}

// Replace, Toggle word wrap and Go forward (docs/architecture/workbench.md,
// "Commands and input"; docs/architecture/tools.md, "Editor navigation").

type Platform = 'macos' | 'windows' | 'linux'

const workbench = (id: string, platform: Platform) =>
  `/iframe.html?id=screens-workbench--${id}&viewMode=story&globals=a11y.manual:!true&args=platform:${platform}`

/** Opens `scratch.md` in a tab and puts the cursor at its start. */
async function openScratch(page: Page, platform: Platform) {
  await page.goto(workbench('files', platform))
  await page.getByRole('treeitem', { name: /^scratch\.md/ }).dblclick()
  const editor = page.getByRole('textbox', { name: 'scratch.md' })
  await expect(editor).toBeFocused()
  await expect(editor).toContainText('# Job queue')
  return editor
}

const replaceKey = (platform: Platform) =>
  platform === 'macos' ? 'Meta+Alt+f' : 'Control+h'
const menuTrigger = (page: Page) =>
  page.locator('[data-slot="menubar-trigger"]:focus')
const wrapped = (page: Page) => page.locator('.cm-content.cm-lineWrapping')

for (const platform of ['windows', 'macos'] as const)
  test(`Replace opens the search with its replace row, and the focus goes to the replace field only with a query (${platform})`, async ({
    page,
  }) => {
    const editor = await openScratch(page, platform)
    await editor.press(replaceKey(platform))
    const find = page.getByRole('textbox', { name: 'Find' })
    const replace = page.getByRole('textbox', { name: 'Replace' })
    await expect(
      page.getByRole('button', { name: 'Show replace' }),
    ).toHaveAttribute('aria-expanded', 'true')
    await expect(replace).toBeVisible()
    await expect(find).toBeFocused()

    // With the selection as the query, the replace field takes the focus,
    // also from the find field of the open panel.
    await find.press('Escape')
    await expect(editor).toBeFocused()
    await editor.press('Shift+End')
    await editor.press(replaceKey(platform))
    await expect(find).toHaveValue('# Job queue')
    await expect(replace).toBeFocused()
    await find.focus()
    await find.press(replaceKey(platform))
    await expect(replace).toBeFocused()
  })

test('Replace is in the Edit menu below Find, with its key', async ({
  page,
}) => {
  await openScratch(page, 'windows')
  await page
    .getByRole('menubar', { name: 'Menu' })
    .getByRole('menuitem', { name: 'Edit' })
    .click()
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem', { name: /^Find\b/ })).toBeVisible()
  const items = menu.getByRole('menuitem')
  const names = await items.allTextContents()
  const find = names.findIndex((name) => name.startsWith('Find'))
  expect(names[find + 1]).toMatch(/^ReplaceCtrl\+H$/)
  await items.nth(find + 1).click()
  await expect(page.getByRole('textbox', { name: 'Replace' })).toBeVisible()
})

for (const platform of ['windows', 'macos'] as const)
  test(`Alt+Z toggles the word wrap of the tab in the editor only, and never opens the menu bar (${platform})`, async ({
    page,
  }) => {
    const editor = await openScratch(page, platform)
    await expect(wrapped(page)).toHaveCount(0)
    await editor.press('Alt+z')
    await expect(wrapped(page)).toHaveCount(1)
    await expect(editor).toBeFocused()
    await expect(menuTrigger(page)).toHaveCount(0)

    // Another tab follows the setting; the tab of scratch.md keeps its own.
    const row = page.getByRole('treeitem', { name: /^README\.md/ }).first()
    await row.dblclick()
    const readme = page.getByRole('textbox', { name: 'README.md' })
    await expect(readme).toBeFocused()
    await expect(wrapped(page)).toHaveCount(0)
    await page.getByRole('tab', { name: /^scratch\.md/ }).click()
    await expect(wrapped(page)).toHaveCount(1)

    // Outside the editor, the key goes on and changes nothing.
    await row.focus()
    await row.press('Alt+z')
    await page.getByRole('tab', { name: /^scratch\.md/ }).click()
    await expect(wrapped(page)).toHaveCount(1)
    await expect(menuTrigger(page)).toHaveCount(0)

    await editor.click()
    await editor.press('Alt+z')
    await expect(wrapped(page)).toHaveCount(0)
    await expect(menuTrigger(page)).toHaveCount(0)
  })

test('the View menu toggles the word wrap and shows Alt+Z', async ({
  page,
}) => {
  await openScratch(page, 'windows')
  await page
    .getByRole('menubar', { name: 'Menu' })
    .getByRole('menuitem', { name: 'View' })
    .click()
  const item = page
    .getByRole('menu')
    .getByRole('menuitem', { name: /^Toggle word wrap/ })
  await expect(item).toContainText('Alt+Z')
  await item.click()
  await expect(wrapped(page)).toHaveCount(1)
})

for (const platform of ['windows', 'linux'] as const)
  test(`Ctrl+H and Alt+Z reach the program in a terminal (${platform})`, async ({
    page,
  }) => {
    // xterm reads the platform on import. On a Mac it leaves Option to
    // text input, even when the story shows Windows or Linux.
    await page.addInitScript((platform) => {
      Object.defineProperty(Navigator.prototype, 'platform', {
        get: () => (platform === 'windows' ? 'Win32' : 'Linux x86_64'),
      })
    }, platform)
    await page.goto(workbench('terminal', platform))
    await page
      .locator('.xterm-screen')
      .filter({ visible: true })
      .first()
      .waitFor()
    const input = page.getByRole('textbox', { name: 'Terminal input' })
    await input.focus()
    await page.evaluate(() => {
      window.terminalInput = []
    })
    await page.keyboard.press('Control+h')
    await page.keyboard.press('Alt+z')
    await expect
      .poll(() => page.evaluate(() => window.terminalInput ?? []))
      .toEqual(expect.arrayContaining(['\x08', '\x1bz']))
    await expect(input).toBeFocused()
    await expect(menuTrigger(page)).toHaveCount(0)
    await expect(page.locator('.cm-vv-search')).toHaveCount(0)
  })

test('Go forward returns to each place that Go back left', async ({ page }) => {
  const editor = await openScratch(page, 'macos')
  await editor.press('Control+g')
  const line = page.locator('.cm-goto-line input[name=line]')
  await line.fill('10')
  await line.press('Enter')
  const current = page.locator('.cm-lineNumbers:visible .cm-activeLineGutter')
  await expect(current).toHaveText('10')
  // The keys of VS Code on macOS: Control+- and Control+Shift+-.
  await editor.press('Control+Minus')
  await expect(current).toHaveText('1')
  await editor.press('Control+Shift+Minus')
  await expect(current).toHaveText('10')
  await expect(editor).toBeFocused()

  // The palette and the View menu name the pair.
  await editor.press('Control+Minus')
  await expect(current).toHaveText('1')
  await editor.press('Meta+Shift+p')
  const palette = page.getByRole('combobox', { name: 'Command' })
  await palette.fill('Go forward')
  await page.getByRole('option', { name: /^Go forward/ }).click()
  await expect(current).toHaveText('10')
})

test('the replace row stays through a layout switch of a diff', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 700 })
  await open(page, 'diff-harness')
  await content(page).click()
  await page.keyboard.press(`${await mod(page)}+f`)
  await page.getByRole('button', { name: 'Show replace' }).click()
  await page.getByRole('textbox', { name: 'Replace' }).fill('LIMIT')
  await page.setViewportSize({ width: 500, height: 700 })
  await expect(page.locator('.cm-editor')).toHaveCount(1)
  await expect(
    page.getByRole('button', { name: 'Show replace' }),
  ).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('textbox', { name: 'Replace' })).toHaveValue(
    'LIMIT',
  )
})
