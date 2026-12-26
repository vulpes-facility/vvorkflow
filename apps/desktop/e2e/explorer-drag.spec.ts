import { expect, test, type Locator, type Page } from '@playwright/test'

// Drags of entries of the Explorer with the mouse
// (docs/architecture/workbench.md, "Explorer drags").

declare global {
  interface Window {
    terminalInput?: string[]
  }
}

const story = (id: string, platform = 'macos') =>
  `/iframe.html?id=screens-workbench--${id}&viewMode=story&globals=a11y.manual:!true&args=platform:${platform}`

const row = (page: Page, name: RegExp) =>
  page.getByRole('treeitem', { name }).first()

/**
 * Drags `from` to a point of `to` with the mouse, with `keys` held, and
 * rests there for `rest` ms before the drop.
 */
async function drag(
  page: Page,
  from: Locator,
  to: Locator,
  {
    keys = [],
    rest = 0,
    at,
  }: { keys?: string[]; rest?: number; at?: (box: Box) => Point } = {},
) {
  const source = (await from.boundingBox())!
  await page.mouse.move(source.x + 20, source.y + source.height / 2)
  for (const key of keys) await page.keyboard.down(key)
  await page.mouse.down()
  const box = (await to.boundingBox())!
  const point = at?.(box) ?? {
    x: box.x + Math.min(40, box.width / 2),
    y: box.y + box.height / 2,
  }
  await page.mouse.move(point.x, point.y, { steps: 8 })
  if (rest) await page.waitForTimeout(rest)
  await page.mouse.up()
  for (const key of keys) await page.keyboard.up(key)
}
type Box = { x: number; y: number; width: number; height: number }
type Point = { x: number; y: number }

test('a drag moves into a folder, Ctrl or Option copies, and a name in use asks for a new one', async ({
  page,
}) => {
  for (const [platform, key] of [
    ['windows', 'Control'],
    ['macos', 'Alt'],
  ] as const) {
    await page.goto(story('explorer', platform))
    const scratch = row(page, /^scratch\.md/)
    const desktop = row(page, /^desktop\b/)
    // The badge at the pointer tells a copy in words.
    const source = (await scratch.boundingBox())!
    await page.mouse.move(source.x + 20, source.y + source.height / 2)
    await page.keyboard.down(key)
    await page.mouse.down()
    const target = (await desktop.boundingBox())!
    await page.mouse.move(target.x + 30, target.y + target.height / 2, {
      steps: 8,
    })
    await expect(page.getByText('Copy into desktop')).toBeVisible()
    await expect(page.getByText('Copy', { exact: true })).toBeVisible()
    await page.mouse.up()
    await page.keyboard.up(key)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(
      page.getByRole('treeitem', { name: /^scratch\.md/ }),
    ).toHaveCount(2)
  }

  // A copy into the folder of its file asks for a free name.
  await drag(page, row(page, /^README\.md/), row(page, /^scratch\.md/), {
    keys: ['Alt'],
  })
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue(
    'README copy.md',
  )
  await dialog.getByRole('textbox', { name: 'Name' }).press('Enter')
  await expect(row(page, /^README copy\.md/)).toBeVisible()

  // A move needs no key, and asks nothing.
  await drag(page, row(page, /^README copy\.md/), row(page, /^desktop\b/))
  await expect(dialog).toHaveCount(0)
  await expect(row(page, /^README copy\.md/)).toHaveAttribute('aria-level', '5')
})

test('a drag that rests on a closed folder opens it', async ({ page }) => {
  await page.goto(story('explorer'))
  const dist = row(page, /^dist\b/)
  await expect(dist).toHaveAttribute('aria-expanded', 'false')
  await drag(page, row(page, /^scratch\.md/), dist, { rest: 1200 })
  await expect(dist).toHaveAttribute('aria-expanded', 'true')
  await expect(row(page, /^scratch\.md/)).toHaveAttribute('aria-level', '4')
})

test('a drag to another worktree tells why it does not move', async ({
  page,
}) => {
  await page.goto(story('explorer'))
  await drag(page, row(page, /^scratch\.md/), row(page, /^main\b/))
  await expect(
    page.getByRole('dialog', { name: 'Could not transfer the items' }),
  ).toContainText('same worktree')
  await expect(row(page, /^scratch\.md/)).toHaveAttribute('aria-level', '3')
})

test('a drag of files to an editor group opens them there, or splits the group at its edge', async ({
  page,
}) => {
  await page.goto(story('files'))
  const groups = page.locator('.dv-groupview')
  await expect(groups).toHaveCount(1)
  const group = groups.first()
  await drag(page, row(page, /^scratch\.md/), group, {
    at: (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 }),
  })
  await expect(
    page.getByRole('tab', { name: 'scratch.md', exact: true }),
  ).toBeVisible()
  await expect(groups).toHaveCount(1)
  // The outer quarter of the right side splits the group there.
  await drag(page, row(page, /^README\.md/), group, {
    at: (box) => ({ x: box.x + box.width - 12, y: box.y + box.height / 2 }),
  })
  await expect(groups).toHaveCount(2)
  await expect(
    page.locator('.dv-active-group [role="tab"][aria-selected="true"]'),
  ).toHaveAttribute('aria-label', 'README.md')
  // The rows stay where they were.
  await expect(row(page, /^scratch\.md/)).toHaveAttribute('aria-level', '3')
})

test('a drag to a terminal pastes the quoted path for its shell', async ({
  page,
}) => {
  await page.goto(story('terminal'))
  const terminal = page.locator('[data-drop-zone="terminal"]').first()
  await terminal.locator('.xterm-screen').waitFor()
  await page.evaluate(() => {
    window.terminalInput = []
  })
  await drag(page, row(page, /^scratch\.md/), terminal, {
    at: (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 }),
  })
  await expect
    .poll(() => page.evaluate(() => window.terminalInput?.join('')))
    .toContain(`'~/code/vvorkflow.terminal-tabs/scratch.md' `)
  await expect(row(page, /^scratch\.md/)).toHaveAttribute('aria-level', '3')
})
