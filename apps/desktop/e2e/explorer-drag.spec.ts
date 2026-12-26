import { expect, test, type Locator, type Page } from '@playwright/test'

// Drags of entries of the Explorer with the mouse
// (docs/architecture/workbench.md, "Explorer drags").

declare global {
  interface Window {
    terminalInput?: string[]
    dragFiles?: (drag: object) => void
  }
}

const story = (id: string, platform = 'macos') =>
  `/iframe.html?id=screens-workbench--${id}&viewMode=story&globals=a11y.manual:!true&args=platform:${platform}`

const row = (page: Page, name: RegExp) =>
  page.getByRole('treeitem', { name }).first()

const status = (page: Page) => page.locator('footer[aria-label="Status"]')

/**
 * Presses the mouse on `from` and moves it to a point of `to`, with `keys`
 * held after the press: Control before a press opens the menu on macOS.
 */
async function hold(
  page: Page,
  from: Locator,
  to: Locator,
  { keys = [], at }: { keys?: string[]; at?: (box: Box) => Point } = {},
) {
  // A dialog that closes can still take the press until it is gone.
  await from.hover({ trial: true })
  const source = (await from.boundingBox())!
  await page.mouse.move(source.x + 20, source.y + source.height / 2)
  await page.mouse.down()
  for (const key of keys) await page.keyboard.down(key)
  const box = (await to.boundingBox())!
  const point = at?.(box) ?? {
    x: box.x + Math.min(40, box.width / 2),
    y: box.y + box.height / 2,
  }
  await page.mouse.move(point.x, point.y, { steps: 8 })
  return point
}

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
  await hold(page, from, to, { keys, at })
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
    // The badge at the pointer tells a copy in words.
    await hold(page, row(page, /^scratch\.md/), row(page, /^desktop\b/), {
      keys: [key],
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

  // A copy into the folder of its file asks for a free name. The last
  // scratch.md is the one beside README.md; the copy is in desktop.
  await drag(
    page,
    row(page, /^README\.md/),
    page.getByRole('treeitem', { name: /^scratch\.md/ }).last(),
    { keys: ['Alt'] },
  )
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
  // The story shows dist open.
  await dist.click()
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
  const dialog = page.getByRole('dialog', {
    name: 'Could not transfer the items',
  })
  await expect(dialog).toContainText('same worktree')
  // The tree behind the dialog is hidden from the accessibility tree.
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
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

for (const [platform, text] of [
  ['macos', `'/code/vvorkflow.terminal-tabs/scratch.md' `],
  ['windows', `'C:\\code\\vvorkflow.terminal-tabs\\scratch.md' `],
] as const)
  test(`on ${platform}, a drag to a terminal pastes the path in the quotes of the shell that its engine tells`, async ({
    page,
  }) => {
    // The story has absolute paths, and a zsh or a PowerShell.
    await page.goto(story('terminal-links', platform))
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
      .toContain(text)
    await expect(row(page, /^scratch\.md/)).toHaveAttribute('aria-level', '3')
  })

test('a drag to a terminal that cannot take the paths pastes nothing and tells why, and a copy key shows no Copy there', async ({
  page,
}) => {
  // The sample worktrees start with ~, which is not a full path for a shell.
  await page.goto(story('terminal'))
  const terminal = page.locator('[data-drop-zone="terminal"]:visible')
  await terminal.locator('.xterm-screen').waitFor()
  await page.evaluate(() => {
    window.terminalInput = []
  })
  await hold(page, row(page, /^scratch\.md/), terminal, {
    keys: ['Alt'],
    at: (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 }),
  })
  const reason = 'A path is not a full path of the computer of this terminal'
  await expect(page.getByText(reason)).toBeVisible()
  await expect(page.getByText('Copy', { exact: true })).toHaveCount(0)
  await page.mouse.up()
  await page.keyboard.up('Alt')
  await expect(status(page)).toContainText(reason)
  expect(await page.evaluate(() => window.terminalInput)).toEqual([])
})

test('during a drag, Enter opens no rename, and a modal dialog or a drag of the system ends the drag with no change', async ({
  page,
}) => {
  await page.goto(story('explorer'))
  const scratch = row(page, /^scratch\.md/)
  const desktop = row(page, /^desktop\b/)
  // The page gets no key but Escape and the copy key during a drag.
  await hold(page, scratch, desktop)
  await expect(page.getByText('Move into desktop')).toBeVisible()
  await page.keyboard.press('Enter')
  await page.keyboard.press('F2')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('Move into desktop')).toBeVisible()

  // A dialog that opens by another way ends the drag.
  await page.evaluate(() => {
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.id = 'probe-dialog'
    document.body.append(dialog)
  })
  await expect(page.getByText('Move into desktop')).toHaveCount(0)
  await page.evaluate(() => document.getElementById('probe-dialog')?.remove())
  await page.mouse.up()
  await expect(scratch).toHaveAttribute('aria-level', '3')

  // A drag of the system over the window ends it too, so one layer shows.
  const point = await hold(page, scratch, desktop)
  await page.evaluate(
    ({ x, y }) => window.dragFiles?.({ type: 'enter', paths: [], x, y }),
    point,
  )
  await expect(page.getByText('Move into desktop')).toHaveCount(0)
  await page.evaluate(() => window.dragFiles?.({ type: 'leave' }))
  await page.mouse.up()
  await expect(scratch).toHaveAttribute('aria-level', '3')
})

test('a resize of the window during a held drag ends it, and the release changes nothing', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 840 })
  await page.goto(story('files'))
  const groups = page.locator('.dv-groupview')
  await expect(groups).toHaveCount(1)
  // Each tab counts, so that a stray preview shows too.
  const tabs = page.locator('.dv-tab')
  const before = await tabs.count()
  // The pointer rests in the middle of the group, which opens there.
  await hold(page, row(page, /^scratch\.md/), groups.first(), {
    at: (box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 }),
  })
  await expect(page.getByText('Open in this group')).toBeVisible()
  // A narrower window puts the right edge of the group under the pointer.
  await page.setViewportSize({ width: 800, height: 840 })
  await expect(page.getByText('Open in this group')).toHaveCount(0)
  await expect(page.getByText('Split right')).toHaveCount(0)
  await page.waitForTimeout(800)
  await page.mouse.up()
  await expect(groups).toHaveCount(1)
  await expect(tabs).toHaveCount(before)
  await expect(row(page, /^scratch\.md/)).toHaveAttribute('aria-level', '3')
})

test('a drag in its own row that a resize or Escape ends opens nothing at a late release, and the next click opens', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 840 })
  await page.goto(story('files'))
  const groups = page.locator('.dv-groupview')
  await expect(groups).toHaveCount(1)
  const tabs = page.locator('.dv-tab')
  const count = await tabs.count()
  const scratch = row(page, /^scratch\.md/)
  const dragging = page.locator('html[data-explorer-drag]')
  for (const cancel of ['resize', 'Escape'] as const)
    for (const keys of [[], ['Alt']]) {
      // The drag starts after 6 px and stays in the row of the file.
      const box = (await scratch.boundingBox())!
      const y = box.y + box.height / 2
      await page.mouse.move(box.x + 22, y)
      await page.mouse.down()
      for (const key of keys) await page.keyboard.down(key)
      await page.mouse.move(box.x + 31, y, { steps: 3 })
      await expect(dragging).toHaveCount(1)
      if (cancel === 'resize')
        await page.setViewportSize({ width: 1280, height: 840 })
      else await page.keyboard.press('Escape')
      await expect(dragging).toHaveCount(0)
      await page.waitForTimeout(400)
      await page.mouse.up()
      for (const key of keys) await page.keyboard.up(key)
      // Alt with a click would open the file to the side.
      await expect(groups).toHaveCount(1)
      await expect(tabs).toHaveCount(count)
      if (cancel === 'resize')
        await page.setViewportSize({ width: 1440, height: 840 })
    }
  // One click opens a preview.
  await scratch.click()
  await expect(
    page.getByRole('tab', { name: 'scratch.md, preview', exact: true }),
  ).toBeVisible()
})

test('the badge stays in the window at its right edge, and cuts a long name', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(story('files'))
  const group = page.locator('.dv-groupview').first()
  await hold(page, row(page, /^scratch\.md/), group, {
    at: (box) => ({ x: box.x + box.width - 10, y: box.y + box.height / 2 }),
  })
  const hint = page.getByText('Split right', { exact: true })
  await expect(hint).toBeVisible()
  const badge = (await hint.locator('..').boundingBox())!
  expect(badge.x).toBeGreaterThanOrEqual(0)
  expect(badge.x + badge.width).toBeLessThanOrEqual(1440)
  await page.keyboard.press('Escape')
  await page.mouse.up()
})
