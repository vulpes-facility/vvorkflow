import { expect, test, type Page } from '@playwright/test'

// Pinned tabs, the batch closes, Reopen closed tab, and the paths of a tab
// (docs/architecture/workbench.md, "Tabs").
const story =
  '/iframe.html?id=screens-workbench--pinned-tabs&viewMode=story&globals=a11y.manual:!true'

declare global {
  interface Window {
    /** The text of each write to the clipboard, in this test. */
    copied?: string[]
  }
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: (text: string) => {
          ;(window.copied ??= []).push(text)
          return Promise.resolve()
        },
      },
    })
  })
  await page.goto(story)
  await page.getByRole('tab', { name: 'README.md, pinned' }).waitFor()
})

/** The names of the tabs of the editor area, in the order of the strip. */
const strip = (page: Page) =>
  page
    .locator('.dv-tabs-container [role="tab"]')
    .evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute('aria-label')))

const tab = (page: Page, name: string) =>
  page.getByRole('tab', { name, exact: true })

async function menu(page: Page, name: string, item: string) {
  await tab(page, name).click({ button: 'right' })
  await page.getByRole('menuitem', { name: item, exact: true }).click()
}

test('a pin moves a tab to the end of the pinned tabs, and an unpin to the start of the others', async ({
  page,
}) => {
  expect(await strip(page)).toEqual([
    'README.md, pinned',
    'zsh feat/terminal-tabs, pinned',
    'Welcome',
    'package.json',
    'editor-area.tsx',
    'scratch.md',
  ])
  await menu(page, 'scratch.md', 'Pin tab')
  await expect(tab(page, 'scratch.md, pinned')).toBeVisible()
  expect((await strip(page)).slice(0, 3)).toEqual([
    'README.md, pinned',
    'zsh feat/terminal-tabs, pinned',
    'scratch.md, pinned',
  ])
  // The middle button leaves a pinned tab open; the pin unpins it.
  await tab(page, 'scratch.md, pinned').click({ button: 'middle' })
  await expect(tab(page, 'scratch.md, pinned')).toBeVisible()
  await page.getByTitle('Unpin README.md', { exact: true }).click()
  expect(await strip(page)).toEqual([
    'zsh feat/terminal-tabs, pinned',
    'scratch.md, pinned',
    'README.md',
    'Welcome',
    'package.json',
    'editor-area.tsx',
  ])
  // A move by the keyboard stays on its side of the pinned tabs.
  await tab(page, 'README.md').click()
  await page.keyboard.press('Control+Shift+PageUp')
  expect((await strip(page))[2]).toBe('README.md')
})

test('the batch closes keep the pinned tabs, and Reopen closed tab brings the last ones back in their places', async ({
  page,
}) => {
  await menu(page, 'Welcome', 'Close')
  await menu(page, 'package.json', 'Close to the right')
  expect(await strip(page)).toEqual([
    'README.md, pinned',
    'zsh feat/terminal-tabs, pinned',
    'package.json',
  ])
  await menu(page, 'README.md, pinned', 'Close all')
  expect(await strip(page)).toEqual([
    'README.md, pinned',
    'zsh feat/terminal-tabs, pinned',
  ])
  // The story is the window of macOS, where the key has Command.
  const reopen = 'Meta+Shift+T'
  await tab(page, 'README.md, pinned').click()
  await page.keyboard.press(reopen)
  await expect(tab(page, 'package.json')).toBeVisible()
  await page.keyboard.press(reopen)
  await page.keyboard.press(reopen)
  expect(await strip(page)).toEqual([
    'README.md, pinned',
    'zsh feat/terminal-tabs, pinned',
    'package.json',
    'editor-area.tsx',
    'scratch.md',
  ])
  await expect(tab(page, 'editor-area.tsx')).toHaveAttribute(
    'aria-selected',
    'true',
  )
})

test('the menu of a file tab copies its paths and shows it in the Explorer', async ({
  page,
}) => {
  await menu(page, 'editor-area.tsx', 'Copy path')
  await menu(page, 'editor-area.tsx', 'Copy relative path')
  await expect
    .poll(() => page.evaluate(() => window.copied))
    .toEqual([
      '~/code/vvorkflow.terminal-tabs/apps/desktop/src/pages/workbench/editor-area.tsx',
      'apps/desktop/src/pages/workbench/editor-area.tsx',
    ])
  const row = page.getByRole('treeitem', { name: /^editor-area\.tsx/ })
  const folder = page.getByRole('treeitem', { name: /^workbench/ })
  const reveal = async () => {
    await menu(page, 'editor-area.tsx', 'Reveal in Explorer')
    // The row can take focus before the closing menu returns it to the tab.
    await expect(
      page.locator('[data-slot="context-menu-content"]'),
    ).toHaveCount(0)
    await expect(row).toBeFocused()
    await expect(row).toHaveAttribute('aria-selected', 'true')
    await expect(folder).toHaveAttribute('aria-expanded', 'true')
  }
  await reveal()
  await page.keyboard.press('ArrowLeft')
  await expect(folder).toBeFocused()
  // With the folders open the row is ready as soon as the command runs.
  await reveal()
})
