import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

const story = (name: string) =>
  '/iframe.html?id=screens-workbench--' +
  name +
  '&viewMode=story&globals=a11y.manual:!true'
const item = (page: Page, name: string) =>
  page.getByRole('menuitem', { name, exact: true })
const menu = (page: Page) => page.getByRole('menu')

test('blank space suppresses browser commands and preserves the Explorer menu', async ({
  page,
}) => {
  await page.goto(story('files'))
  const row = page.getByRole('treeitem', { name: /^scratch\.md/ })
  await expect(row).toBeVisible()
  await page.evaluate(() => {
    document.addEventListener('contextmenu', (event) => {
      document.body.dataset.blocked = String(event.defaultPrevented)
    })
  })
  for (const region of ['activity-bar', 'status-bar']) {
    await page
      .locator('body')
      .evaluate((body) => body.removeAttribute('data-blocked'))
    await page
      .locator('[data-region="' + region + '"]')
      .click({ button: 'right' })
    await expect(page.locator('body')).toHaveAttribute('data-blocked', 'true')
    await expect(menu(page)).toHaveCount(0)
  }
  await row.click({ button: 'right' })
  await expect(item(page, 'Rename…')).toBeVisible()
})

test('editor actions use the document selection and history', async ({
  page,
}) => {
  await page.goto(story('files'))
  await page.getByRole('treeitem', { name: /^scratch\.md/ }).dblclick()
  const editor = page.getByRole('textbox', { name: 'scratch.md' })
  await editor.click({ button: 'right', position: { x: 10, y: 8 } })
  await expect(menu(page).getByRole('menuitem')).toHaveCount(4)
  await expect(item(page, 'Cut')).toBeDisabled()
  await expect(item(page, 'Copy')).toBeDisabled()
  await expect(item(page, 'Paste')).toBeEnabled()
  await expect(item(page, 'Select all')).toContainText('⌘A')
  await page.evaluate(() =>
    Promise.allSettled(
      document.getAnimations().map((animation) => animation.finished),
    ),
  )
  const results = await new AxeBuilder({ page })
    .include('[role="menu"]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(results.violations.map(({ id }) => id)).toEqual([])
  await item(page, 'Select all').click()
  await expect(editor).toBeFocused()
  await editor.press('Shift+F10')
  await expect(item(page, 'Copy')).toBeEnabled()
  await expect(item(page, 'Cut')).toBeEnabled()
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: { readText: async () => 'new draft' },
    }),
  )
  await item(page, 'Paste').click()
  await expect(editor).toHaveText('new draft')
  await editor.press('Meta+z')
  await expect(editor).toContainText('# Job queue')
})

test('a read-only editor allows selection and copy', async ({ page }) => {
  await page.goto(story('agents'))
  await page.getByRole('tab', { name: 'Agents' }).click()
  await page
    .getByRole('button', { name: '~/.codex/AGENTS.md', exact: true })
    .click()
  const editor = page.getByRole('textbox', { name: '~/.codex/AGENTS.md' })
  await editor.press('Meta+a')
  await editor.press('ContextMenu')
  await expect(item(page, 'Cut')).toBeDisabled()
  await expect(item(page, 'Paste')).toBeDisabled()
  await expect(item(page, 'Copy')).toBeEnabled()
  await expect(menu(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(editor).toBeFocused()
})

test('Escape closes just the edit menu in the command palette', async ({
  page,
}) => {
  await page.goto(story('command-palette'))
  await page.getByRole('tab', { name: 'Explorer' }).press('F1')
  const field = page.getByRole('combobox', { name: 'Command' })
  await field.click({ button: 'right' })
  await expect(menu(page)).toBeFocused()
  await expect(menu(page).getByRole('menuitem')).toHaveCount(6)
  for (const name of ['Undo', 'Redo', 'Cut', 'Copy', 'Select all'])
    await expect(item(page, name)).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(menu(page)).toHaveCount(0)
  await expect(field).toBeFocused()
  await page.keyboard.insertText('view')
  await field.press('Shift+F10')
  await item(page, 'Undo').click()
  await expect(field).toHaveValue('')
  await field.press('ContextMenu')
  await item(page, 'Redo').click()
  await expect(field).toHaveValue('view')
})

test('rename selects the stem on opening and takes the first typed key', async ({
  page,
}) => {
  await page.goto(story('explorer'))
  await page
    .getByRole('treeitem', { name: /^scratch\.md/ })
    .click({ button: 'right' })
  // Finish the Explorer and edit menu exit animations in the same frame.
  await page.addStyleTag({
    content: `[data-slot="context-menu-content"][data-closed] {
      animation-duration: 30s !important;
    }`,
  })
  // Record the first state before a later focus event can hide a race.
  const opening = await page.evaluateHandle(() => {
    const state: { focused?: boolean; selection?: (number | null)[] } = {}
    const observer = new MutationObserver(() => {
      const field = document.querySelector<HTMLInputElement>(
        '[role="dialog"] input',
      )
      if (!field) return
      observer.disconnect()
      state.focused = document.activeElement === field
      state.selection = [field.selectionStart, field.selectionEnd]
    })
    observer.observe(document.body, { childList: true, subtree: true })
    return state
  })
  await item(page, 'Rename…').click()
  await page.keyboard.press('z')
  expect(await opening.jsonValue()).toEqual({
    focused: true,
    selection: [0, 'scratch'.length],
  })
  const field = page.getByRole('textbox', { name: 'Name', exact: true })
  await expect(field).toHaveValue('z.md')
  const focus = await page.evaluateHandle(() => {
    const record = { returnedToTree: false }
    document.addEventListener('focusin', (event) => {
      if (
        event.target instanceof Element &&
        event.target.matches('[role="treeitem"]')
      )
        record.returnedToTree = true
    })
    return record
  })
  // Escape must close only the menu, even before the next frame.
  await page.keyboard.press('Shift+F10')
  await page.keyboard.press('Escape')
  const closing = page.locator(
    '[data-slot="context-menu-content"][data-closed]',
  )
  await expect(closing).toHaveCount(2)
  await closing.evaluateAll((elements) => {
    for (const element of elements.reverse())
      for (const animation of element.getAnimations()) animation.finish()
  })
  await expect(closing).toHaveCount(0)
  await expect(field).toBeFocused()
  await page.keyboard.press('y')
  await expect(field).toHaveValue('zy.md')
  expect(await focus.jsonValue()).toEqual({ returnedToTree: false })
})

test('the rename menu keeps the dialog and the selection', async ({ page }) => {
  await page.goto(story('explorer'))
  await page
    .getByRole('treeitem', { name: /^scratch\.md/ })
    .click({ button: 'right' })
  await item(page, 'Rename…').click()
  await page.keyboard.press('Shift+F10')
  await expect(item(page, 'Copy')).toBeEnabled()
  await expect(menu(page)).toBeFocused()
  await page.keyboard.press('End')
  await expect(item(page, 'Select all')).toBeFocused()
  await page.keyboard.press('Enter')
  const field = page.getByRole('textbox', { name: 'Name', exact: true })
  await expect(field).toBeFocused()
  await page.keyboard.type('other')
  await expect(field).toHaveValue('other')
})

test('paste in Search updates the field and can be undone', async ({
  page,
}) => {
  await page.goto(story('search'))
  await page.getByRole('tab', { name: 'Search' }).click()
  const field = page.getByRole('searchbox', { name: 'Search text' })
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: { readText: async () => 'query' },
    }),
  )
  await field.click({ button: 'right' })
  await item(page, 'Paste').click()
  await expect(field).toHaveValue('query')
  await field.press('Shift+F10')
  await item(page, 'Undo').click()
  await expect(field).toHaveValue('')
})

test('a late paste cannot replace a new selection in Settings', async ({
  page,
}) => {
  await page.goto(story('files'))
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const field = page.getByRole('textbox', { name: 'Search settings' })
  await field.fill('terminal')
  await field.press('End')
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        readText: () =>
          new Promise<string>((resolve) => {
            document.addEventListener('keyup', () => resolve('late'), {
              once: true,
            })
          }),
      },
    })
  })
  await field.press('Shift+F10')
  await item(page, 'Paste').click()
  await expect(field).toBeFocused()
  await field.press('Shift+ArrowLeft')
  await page.keyboard.type('s')
  await expect(field).toHaveValue('terminas')
})

test('Find inside a code editor uses the history of the field', async ({
  page,
}) => {
  await page.goto(story('files'))
  await page.getByRole('treeitem', { name: /^scratch\.md/ }).dblclick()
  const editor = page.getByRole('textbox', { name: 'scratch.md' })
  await editor.press('Meta+f')
  const find = page.getByRole('textbox', { name: 'Find', exact: true })
  await expect(find).toBeFocused()
  await page.keyboard.insertText('queue')
  await find.press('Shift+F10')
  await item(page, 'Undo').click()
  await expect(find).toHaveValue('')
  await expect(editor).toContainText('# Job queue')
})

test('the Edit menu returns focus before a delayed paste arrives', async ({
  page,
}) => {
  await page.goto(story('files') + '&args=platform:windows')
  await page.getByRole('treeitem', { name: /^scratch\.md/ }).dblclick()
  const editor = page.getByRole('textbox', { name: 'scratch.md' })
  await editor.press('Control+Home')
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        readText: () =>
          new Promise<string>((resolve) => {
            document.addEventListener('pointermove', () => resolve('saved '), {
              once: true,
            })
          }),
      },
    })
  })
  const edit = item(page, 'Edit')
  await edit.click()
  await item(page, 'Paste').click()
  await expect(menu(page)).toHaveCount(0)
  await expect(editor).toBeFocused()
  await page.mouse.move(10, 10)
  await expect(editor).toContainText('saved # Job queue')
  await edit.click()
  await item(page, 'Undo').click()
  await expect(editor).toBeFocused()
  await expect(editor).not.toContainText('saved # Job queue')
})
