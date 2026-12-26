import { expect, test, type Page } from '@playwright/test'
import { content, drag, groups, open, state } from './tab-strip.js'

// Move tab left, Move tab right, and a drag of a tab
// (docs/architecture/workbench.md, "Tabs"): the keys move the active tab one
// place in its strip and stop at the ends, and its content keeps the focus.
// A drag moves a tab in its strip and to another group.

/** The tab of the active group with a name. */
const tab = (page: Page, name: string) =>
  page
    .locator('.dv-active-group [role="tab"]')
    .filter({ hasText: new RegExp(`^${name}`) })

/**
 * Presses each key, and checks after each one the strip, the selected tab,
 * which the key does not change, and that the focus stays in its content.
 */
async function press(page: Page, presses: [key: string, strip: string[]][]) {
  const { selected } = await state(page)
  for (const [key, strip] of presses) {
    await page.keyboard.press(key)
    await expect
      .poll(() => state(page), `${key} gives ${strip.join(', ')}`)
      .toEqual({ strip, selected, focus: content[selected] })
  }
}

for (const platform of ['windows', 'macos'] as const)
  test(`on ${platform === 'windows' ? 'Windows' : 'macOS'}, Ctrl+Shift+PageDown and Ctrl+Shift+PageUp move the active tab and stop at the ends`, async ({
    page,
  }) => {
    await open(page, platform)
    // From a terminal.
    await press(page, [
      [
        'Control+Shift+PageDown',
        ['Welcome', 'status-bar.tsx', 'codex feat/explorer', 'claude'],
      ],
      [
        'Control+Shift+PageDown',
        ['Welcome', 'status-bar.tsx', 'claude', 'codex feat/explorer'],
      ],
      [
        'Control+Shift+PageDown',
        ['Welcome', 'status-bar.tsx', 'claude', 'codex feat/explorer'],
      ],
      [
        'Control+Shift+PageUp',
        ['Welcome', 'status-bar.tsx', 'codex feat/explorer', 'claude'],
      ],
    ])
    // The program of the terminal gets none of the keys, and the keys after
    // a move reach it.
    expect(await page.evaluate(() => window.terminalInput)).toEqual([])
    await page.keyboard.type('ok')
    await expect
      .poll(() => page.evaluate(() => window.terminalInput?.join('')))
      .toBe('ok')
    // From an editor, to the first place and not past it.
    await page.keyboard.press('Control+Shift+Tab')
    await expect
      .poll(() => state(page))
      .toMatchObject({ selected: 'status-bar.tsx', focus: 'editor' })
    await press(page, [
      [
        'Control+Shift+PageUp',
        ['status-bar.tsx', 'Welcome', 'codex feat/explorer', 'claude'],
      ],
      [
        'Control+Shift+PageUp',
        ['status-bar.tsx', 'Welcome', 'codex feat/explorer', 'claude'],
      ],
    ])
  })

test('Move tab right in the palette moves the active tab, whose content gets the focus when the palette closes', async ({
  page,
}) => {
  await open(page, 'windows')
  await page.keyboard.press('Control+Shift+P')
  const palette = page.getByRole('combobox')
  await palette.fill('Move tab right')
  await expect(
    page.getByRole('option', { name: /^Move tab right/ }),
  ).toHaveAttribute('aria-selected', 'true')
  await palette.press('Enter')
  await expect
    .poll(() => state(page))
    .toEqual({
      strip: ['Welcome', 'status-bar.tsx', 'codex feat/explorer', 'claude'],
      selected: 'codex feat/explorer',
      focus: 'terminal',
    })
})

test('a drag moves a tab in its strip and to another group', async ({
  page,
}) => {
  await open(page, 'windows')
  await drag(page, tab(page, 'claude'), tab(page, 'Welcome'))
  await expect
    .poll(() => groups(page))
    .toEqual([['claude', 'Welcome', 'codex feat/explorer', 'status-bar.tsx']])
  // A second group with a new pane of the file, and a drag to its strip.
  await tab(page, 'status-bar.tsx').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Split right' }).click()
  await expect.poll(() => groups(page)).toHaveLength(2)
  const target = page
    .locator('.dv-groupview')
    .nth(1)
    .locator('[role="tab"]')
    .first()
  await drag(
    page,
    page
      .locator('.dv-groupview')
      .first()
      .locator('[role="tab"]')
      .filter({ hasText: /^claude/ }),
    target,
  )
  await expect
    .poll(() => groups(page))
    .toEqual([
      ['Welcome', 'codex feat/explorer', 'status-bar.tsx'],
      ['claude', 'status-bar.tsx'],
    ])
})

// The empty part of a strip starts no drag of its group, as in VS Code, and
// a press whose release the page does not get ends at a move with no button,
// a blur of the window or Escape (docs/architecture/workbench.md, "Tabs",
// rule 6).
test('the empty part of a strip moves no group, and a move with no button, Escape or a blur ends a held drag of a tab', async ({
  page,
  browserName,
}) => {
  await open(page, 'windows')
  const before = await groups(page)
  /** The shield of dockview, which turns off the selection during a press. */
  const shield = () =>
    page.evaluate(() =>
      document.documentElement.style.getPropertyValue('user-select'),
    )
  const ghost = () =>
    page.evaluate(() =>
      [...document.body.querySelectorAll(':scope > *')].some((element) =>
        element.textContent?.startsWith('Multiple Panels'),
      ),
    )
  const empty = (await page
    .locator('.dv-void-container')
    .first()
    .boundingBox())!
  await page.mouse.move(empty.x + empty.width / 2, empty.y + empty.height / 2)
  await page.mouse.down()
  await page.mouse.move(empty.x + empty.width / 2, empty.y + 200, { steps: 10 })
  expect(await ghost()).toBe(false)
  expect(await shield()).toBe('')
  await page.mouse.up()
  expect(await groups(page)).toEqual(before)

  const ends = ['Escape', 'blur', 'a move with no button'] as const
  for (const end of ends) {
    // Only CDP gives a move with no button while the button is down.
    if (end === 'a move with no button' && browserName !== 'chromium') break
    const box = (await tab(page, 'claude').boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + 4, { steps: 8 })
    await expect.poll(shield).toBe('none')
    if (end === 'Escape') await page.keyboard.press('Escape')
    else if (end === 'blur')
      await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    else
      await (
        await page.context().newCDPSession(page)
      ).send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: box.x + box.width / 2 + 80,
        y: box.y + 4,
        button: 'none',
        buttons: 0,
      })
    await expect.poll(shield, { message: end }).toBe('')
    await page.mouse.up()
    // A cancel drops nothing.
    if (end !== 'a move with no button')
      expect(await groups(page)).toEqual(before)
  }
})

test('the order after a move and after a drag goes to the state of the workspace', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--workspaces&viewMode=story&globals=a11y.manual:!true',
  )
  const saved = () =>
    page.evaluate(() =>
      (
        window as unknown as {
          savedWorkspaces?: Record<
            string,
            { groups: { tabs: { kind: string; path?: string }[] }[] }
          >
        }
      ).savedWorkspaces?.[
        '~/code/vvorkflow.vvorkflow-workspace'
      ]?.groups[0]?.tabs.map(({ kind, path }) => path ?? kind),
    )
  const readme = tab(page, 'README.md')
  await expect(readme).toBeVisible()
  await readme.getByText('README.md', { exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'README.md' })).toBeFocused()
  await page.keyboard.press('Control+Shift+PageDown')
  await expect
    .poll(saved, { timeout: 10_000 })
    .toEqual(['terminal', 'README.md', 'terminal'])
  await drag(page, readme, tab(page, 'codex feat/explorer'))
  await expect
    .poll(saved, { timeout: 10_000 })
    .toEqual(['README.md', 'terminal', 'terminal'])
})
