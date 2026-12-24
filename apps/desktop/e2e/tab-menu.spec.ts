import { expect, test } from '@playwright/test'
import { audit } from './screen-checks.js'

// The menu of an editor tab: the way to move a tab without a drag
// (WCAG 2.2 SC 2.5.7), with the pointer and with the keyboard.
const terminalStory =
  '/iframe.html?id=screens-workbench--terminal&viewMode=story&globals=a11y.manual:!true'

test.beforeEach(async ({ page }) => {
  await page.goto(terminalStory)
  await page
    .locator('.xterm-screen')
    .filter({ visible: true })
    .first()
    .waitFor()
})

const tab = (name: RegExp) => (page: import('@playwright/test').Page) =>
  page.getByRole('tab', { name })
const agentTab = tab(/^codex feat\/explorer/)
const shellTab = tab(/^zsh feat\/terminal-tabs/)

test('a right-click on a tab opens its menu, which splits and moves the tab', async ({
  page,
}, testInfo) => {
  await agentTab(page).click({ button: 'right' })
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Pin tab',
    'Close',
    'Close others',
    'Close to the right',
    'Close saved',
    'Close all',
    'Split right',
  ])

  // The popup fades in, and its colors are final only after the animation.
  await page.evaluate(() =>
    Promise.allSettled(
      document.getAnimations().map((animation) => animation.finished),
    ),
  )
  // The menu passes the WCAG 2.2 A and AA rules, and each item is 24 px high or more.
  const results = await audit(page).include('[role="menu"]').analyze()
  expect(results.violations.map(({ id }) => id)).toEqual([])
  for (const box of await menu
    .getByRole('menuitem')
    .evaluateAll((items) =>
      items.map((item) => item.getBoundingClientRect().height),
    ))
    expect(box).toBeGreaterThanOrEqual(24)
  await page.screenshot({
    path: `screens/${testInfo.project.name}/tab-menu.png`,
  })

  await menu.getByRole('menuitem', { name: 'Split right' }).click()
  await expect(page.locator('.dv-groupview')).toHaveCount(2)
  await expect(agentTab(page)).toBeFocused()

  // Alone in its new group, the tab can only close or move back.
  await agentTab(page).click({ button: 'right' })
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Pin tab',
    'Close',
    'Move to previous group',
  ])
  await menu.getByRole('menuitem', { name: 'Move to previous group' }).click()
  await expect(page.locator('.dv-groupview')).toHaveCount(1)
  await expect(agentTab(page)).toBeFocused()
})

test('Shift+F10 opens the menu of the focused tab, and the focus stays on a tab', async ({
  page,
}) => {
  await shellTab(page).focus()
  await page.keyboard.press('Shift+F10')
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  // A key before the menu takes the focus goes to the tab.
  await expect(menu).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(shellTab(page)).toBeFocused()

  // Close asks first, ends the terminal, and takes the tab away, so the focus
  // goes to the tab that is active next.
  await page.keyboard.press('Shift+F10')
  await expect(menu).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  const close = menu.getByRole('menuitem', { name: 'Close', exact: true })
  await expect(close).toBeFocused()
  // The keyboard focus has the ring, because the highlight alone is faint.
  await expect(close).not.toHaveCSS('box-shadow', 'none')
  await page.keyboard.press('Enter')
  const question = page.getByRole('dialog', { name: /^End the terminal/ })
  await expect(question).toBeVisible()
  await question.getByRole('button', { name: 'End terminal' }).focus()
  await page.keyboard.press('Enter')
  await expect(question).toBeHidden()
  await expect(shellTab(page)).toBeHidden()
  await expect(
    page.locator('.dv-active-group [role="tab"][aria-selected="true"]'),
  ).toBeFocused()
})

test('a click while the menu closes keeps its focus', async ({ page }) => {
  // A slow exit animation keeps the closed menu on the screen, as a slow
  // machine does. The menu gives back the focus only when it unmounts.
  await page.addStyleTag({
    content:
      '[data-slot="context-menu-content"][data-closed] { animation-duration: 1s !important; }',
  })
  await shellTab(page).focus()
  await page.keyboard.press('Shift+F10')
  await expect(page.getByRole('menu')).toBeFocused()
  await page.keyboard.press('Escape')
  await agentTab(page).click()
  await expect(page.locator('[data-slot="context-menu-content"]')).toHaveCount(
    0,
  )
  // The click gives the keyboard to the terminal of the tab.
  await expect(agentTab(page)).toHaveAttribute('aria-selected', 'true')
  await expect(
    page.getByRole('textbox', { name: 'Terminal input' }).filter({
      visible: true,
    }),
  ).toBeFocused()
})

test('the menu of the side bar header sets its width without a drag', async ({
  page,
}) => {
  const panel = page.getByRole('tabpanel', { name: 'Explorer' })
  const width = async () => (await panel.boundingBox())?.width ?? 0
  const header = panel.getByRole('heading', { name: 'Explorer' })
  // The header cannot take the focus: the focus stays in the terminal, and
  // comes back to it after each choice.
  const input = page.getByRole('textbox', { name: 'Terminal input' })
  await input.focus()

  for (const [label, expected] of [
    ['Wide', 420],
    ['Narrow', 240],
    ['Default width', 300],
  ] as const) {
    await header.click({ button: 'right' })
    await page.getByRole('menuitem', { name: label }).click()
    await expect.poll(width).toBe(expected)
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(input).toBeFocused()
  }
})

test('the Menu key opens one menu, also when the browser sends its own contextmenu event', async ({
  page,
}) => {
  await shellTab(page).focus()
  await page.keyboard.press('ContextMenu')
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  // A browser may also send contextmenu to the focused tab element. The open
  // menu hides the rest of the page from the accessibility tree, so find the
  // tab by its class.
  await page.locator('.dv-tab.dv-active-tab').dispatchEvent('contextmenu')
  await expect(menu).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(shellTab(page)).toBeFocused()
})

test('when the menu closes the last tab, the focus goes to the activity bar', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--macos-dark&viewMode=story&globals=a11y.manual:!true',
  )
  const welcome = page.getByRole('tab', { name: 'Welcome' })
  await welcome.focus()
  await page.keyboard.press('Shift+F10')
  await expect(page.getByRole('menuitem')).toHaveText(['Pin tab', 'Close'])
  // A key before the menu takes the focus goes to the tab.
  await expect(page.getByRole('menu')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(welcome).toBeHidden()
  await expect(
    page.getByRole('tab', { name: 'Explorer', exact: true }),
  ).toBeFocused()
})
