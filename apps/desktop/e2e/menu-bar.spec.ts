import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

// The menu bar of the title bar on Windows and Linux (docs/architecture.md,
// "Menus").
const windowsStory =
  '/iframe.html?id=screens-workbench--windows-dark&viewMode=story&globals=a11y.manual:!true'

test.beforeEach(async ({ page }) => {
  await page.goto(windowsStory)
  await page.locator('#storybook-root > *').first().waitFor()
})

test('F10 gives the focus to the menu bar, whose menus show their shortcuts and disabled items', async ({
  page,
}, testInfo) => {
  const bar = page.getByRole('menubar', { name: 'Menu' })
  await expect(bar.getByRole('menuitem')).toHaveText([
    'File',
    'Edit',
    'View',
    'Help',
  ])
  await page.locator('body').press('F10')
  const file = bar.getByRole('menuitem', { name: 'File' })
  await expect(file).toBeFocused()

  await page.keyboard.press('ArrowDown')
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  await expect(
    menu.getByRole('menuitem', { name: /^New project…/ }),
  ).toContainText('Ctrl+N')
  // No tab has unsaved edits, so Save cannot run.
  await expect(menu.getByRole('menuitem', { name: /^Save/ })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  await page.evaluate(() =>
    Promise.allSettled(
      document.getAnimations().map((animation) => animation.finished),
    ),
  )
  const violations = async (selector: string) =>
    (
      await new AxeBuilder({ page })
        .include(selector)
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations.map(({ id }) => id)
  expect(await violations('[role="menu"]')).toEqual([])
  await page.screenshot({
    path: `screens/${testInfo.project.name}/menu-bar.png`,
  })

  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(file).toBeFocused()
  // While a menu is open, Base UI adds focus guards with no name in WebKit.
  expect(await violations('[role="menubar"]')).toEqual([])
  await page.keyboard.press('Escape')
  await expect(file).not.toBeFocused()
})

test('Alt pressed and released alone gives the focus to the menu bar', async ({
  page,
}) => {
  await page.locator('body').press('Alt')
  await expect(
    page.getByRole('menubar', { name: 'Menu' }).getByRole('menuitem', {
      name: 'File',
    }),
  ).toBeFocused()
})

test('an item of a menu runs its command', async ({ page }) => {
  const sideBar = page.locator('[data-region="side-bar"]')
  await expect(sideBar).toBeVisible()
  await page
    .getByRole('menubar', { name: 'Menu' })
    .getByRole('menuitem', { name: 'View' })
    .click()
  await page
    .getByRole('menu')
    .getByRole('menuitem', { name: /^Toggle side bar/ })
    .click()
  await expect(sideBar).toBeHidden()
})
