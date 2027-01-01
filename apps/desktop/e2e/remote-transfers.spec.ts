import { expect, test, type Page, type Locator } from '@playwright/test'
import { audit } from './screen-checks.js'

interface StoryWindow {
  dragFiles: (drag: object) => void
  inspectedDrops?: unknown[]
  transfers: {
    requests: unknown[]
    answers: unknown[]
    ask: (expired?: boolean) => void
    finish: (report?: object) => void
  }
}

const tree = '~/code/vvorkflow.terminal-tabs'
const row = (page: Page, name: RegExp) => page.getByRole('treeitem', { name })
const item = (page: Page, name: string) =>
  page.getByRole('menuitem', { name, exact: true })
const requests = (page: Page) =>
  page.evaluate(() => (window as unknown as StoryWindow).transfers.requests)
const bar = (page: Page) => page.locator('[data-region="status-bar"]')
const editor = (page: Page) => page.getByRole('main', { name: 'Editor' })

async function open(page: Page, theme = 'dark', story = 'remote-explorer') {
  await page.goto(
    `/iframe.html?id=screens-workbench--${story}&viewMode=story&globals=colorScheme:${theme};a11y.manual:!true`,
  )
  await expect(page.getByText('Build box', { exact: true })).toBeVisible()
  await expect(row(page, /^scratch\.md/)).toBeVisible()
  await page.waitForFunction(
    () => !!(window as unknown as StoryWindow).transfers,
  )
}

async function menu(page: Page, name: RegExp) {
  await row(page, name).focus()
  await page.keyboard.press('Shift+F10')
  await expect(page.getByRole('menu')).toBeFocused()
}

/** A transfer can start before the menu gives focus back to the row. */
async function menuReturned(page: Page, name: RegExp) {
  await expect(page.locator('[data-slot="context-menu-content"]')).toHaveCount(
    0,
  )
  await expect(row(page, name)).toBeFocused()
}

async function downloadScratch(page: Page) {
  const scratch = /^scratch\.md/
  await menu(page, scratch)
  await item(page, 'Download…').click()
  await expect(bar(page)).toContainText('Downloading')
  await menuReturned(page, scratch)
}

async function drag(page: Page, where: Locator, drop: boolean) {
  const box = (await where.boundingBox())!
  await page.evaluate(
    ({ x, y, drop }) => {
      const { dragFiles } = window as unknown as StoryWindow
      dragFiles({ type: 'enter', paths: [], x, y })
      dragFiles({ type: 'over', x, y })
      if (drop) dragFiles({ type: 'transfer', token: 'single-use', x, y })
    },
    { x: box.x + box.width / 2, y: box.y + box.height / 2, drop },
  )
}

test('Download keeps the topmost selection in tree order and the queue advances on Cancel', async ({
  page,
}) => {
  await open(page)
  await row(page, /^README\.md/).press('Space')
  await row(page, /^scratch\.md/).click({ modifiers: ['Meta'] })
  await expect(page.getByRole('treeitem', { selected: true })).toHaveCount(2)
  await downloadScratch(page)
  expect(await requests(page)).toEqual([
    {
      kind: 'download',
      singleFile: false,
      entries: [
        { worktree: tree, path: 'scratch.md' },
        { worktree: tree, path: 'README.md' },
      ],
    },
  ])
  const checkout = /^feat\/terminal-tabs/
  await menu(page, checkout)
  await expect(item(page, 'Download…')).toHaveCount(0)
  await item(page, 'Upload folder…').click()
  await expect(bar(page)).toContainText('1 waiting')
  await menuReturned(page, checkout)
  const cancel = bar(page).getByRole('button', { name: 'Cancel', exact: true })
  await cancel.focus()
  await expect(cancel).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(bar(page)).toContainText('Uploading')
  await expect(bar(page)).not.toContainText('waiting')
  await cancel.press('Enter')
  await expect(bar(page)).toContainText('Completed items were kept.')
  await bar(page)
    .getByRole('button', { name: /Notifications/ })
    .click()
  await expect(page.getByText(/^Download cancelled\./).first()).toBeVisible()
})

test('only a single file requests the Save dialog', async ({ page }) => {
  await open(page)
  await downloadScratch(page)
  await menu(page, /^apps\b/)
  await item(page, 'Download…').click()
  await expect(bar(page)).toContainText('1 waiting')
  expect(await requests(page)).toEqual([
    {
      kind: 'download',
      singleFile: true,
      entries: [{ worktree: tree, path: 'scratch.md' }],
    },
    {
      kind: 'download',
      singleFile: false,
      entries: [{ worktree: tree, path: 'apps' }],
    },
  ])
})

test('a read-only device can download and sees the upload reason on a menu and drop', async ({
  page,
}) => {
  await open(page, 'dark', 'read-only-explorer')
  await menu(page, /^scratch\.md/)
  await expect(item(page, 'Upload files…')).toBeDisabled()
  await expect(item(page, 'Upload folder…')).toBeDisabled()
  await expect(item(page, 'Download…')).toBeEnabled()
  await expect(item(page, 'Upload files…')).toHaveAccessibleDescription(
    /permission to change files/,
  )
  await expect(page.getByRole('menu')).toContainText(
    'permission to change files',
  )
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toBeHidden()
  await drag(page, row(page, /^scratch\.md/), true)
  await expect(bar(page)).toContainText('permission to change files')
  expect(await requests(page)).toEqual([])
})

test('only a native Explorer row drop can give the window a selection', async ({
  page,
}) => {
  await open(page)
  await drag(page, editor(page), true)
  await expect(bar(page)).toContainText(
    'drop files on a worktree, folder or file row',
  )
  expect(await requests(page)).toEqual([])
  await drag(page, row(page, /^package\.json/), true)
  await expect(bar(page)).toContainText('Uploading')
  expect(await requests(page)).toEqual([
    {
      kind: 'drop',
      token: 'single-use',
      destination: { worktree: tree, path: 'apps/desktop' },
    },
  ])
  expect(
    await page.evaluate(
      () => (window as unknown as StoryWindow).inspectedDrops,
    ),
  ).toBeUndefined()
})

test('an expired upload asks for a new transfer, with Skip and Cancel still available', async ({
  page,
}) => {
  await open(page)
  await menu(page, /^apps\b/)
  await item(page, 'Upload files…').click()
  await expect(bar(page)).toContainText('Uploading')
  const target = row(page, /^apps\b/)
  await target.focus()
  await page.evaluate(() =>
    (window as unknown as StoryWindow).transfers.ask(true),
  )
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('no longer available')
  await dialog.getByRole('button', { name: 'Retry' }).click()
  await expect(dialog).toBeHidden()
  await expect(target).toBeFocused()
  await page.evaluate(() => (window as unknown as StoryWindow).transfers.ask())
  await dialog.getByRole('button', { name: 'Skip' }).click()
  await expect(dialog).toBeHidden()
  await expect(target).toBeFocused()
  await page.evaluate(() => (window as unknown as StoryWindow).transfers.ask())
  await expect(dialog.getByRole('textbox')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(bar(page)).toContainText('Upload cancelled.')
  await expect(target).toBeFocused()
  expect(
    await page.evaluate(
      () => (window as unknown as StoryWindow).transfers.answers,
    ),
  ).toEqual([{ kind: 'retry' }, { kind: 'skip' }, { kind: 'cancel' }])
})

for (const theme of ['dark', 'light']) {
  test(`the ${theme} Explorer highlights a drop, reports progress and keeps every issue`, async ({
    page,
  }, info) => {
    await open(page, theme)
    const capture = async (state: string) => {
      await page.screenshot({
        path: `screens/${info.project.name}/remote-transfer-${theme}-${state}.png`,
        animations: 'disabled',
        scale: 'css',
      })
    }
    const before = await editor(page).boundingBox()
    const target = row(page, /^apps\b/)
    await target.focus()
    await drag(page, target, false)
    await expect(
      page.getByText('Upload into apps', { exact: true }),
    ).toBeVisible()
    await capture('drop')
    await drag(page, target, true)
    await expect(bar(page)).toContainText('Uploading')
    await expect(bar(page)).toContainText('12 files')
    await expect(bar(page)).toContainText('1.2 GB of 5.0 GB')
    await expect(bar(page)).toContainText('2.4 GB total')
    await expect(
      bar(page).getByRole('button', { name: 'Cancel', exact: true }),
    ).toBeVisible()
    expect(await editor(page).boundingBox()).toEqual(before)
    await capture('progress')
    await expect(target).toBeFocused()
    await page.evaluate(() =>
      (window as unknown as StoryWindow).transfers.ask(),
    )
    const dialog = page.getByRole('dialog', { name: 'Upload 그림.png as' })
    const input = dialog.getByRole('textbox', { name: 'Name' })
    await expect(input).toBeFocused()
    await expect(input).toHaveValue('그림 (2).png')
    await capture('conflict')
    const results = await audit(page).include('[role="dialog"]').analyze()
    expect(results.violations.map(({ id }) => id)).toEqual([])
    await page.keyboard.type('copy')
    await page.keyboard.press('Enter')
    await expect(dialog).toBeHidden()
    await expect(target).toBeFocused()
    expect(
      await page.evaluate(
        () => (window as unknown as StoryWindow).transfers.answers,
      ),
    ).toEqual([{ kind: 'rename', name: 'copy.png' }])
    await page.evaluate(() =>
      (window as unknown as StoryWindow).transfers.finish({
        files: 14,
        skipped: 2,
        failed: 1,
        issues: [
          {
            path: 'assets/.git',
            reason: 'Git data and temporary copies are protected.',
            skipped: true,
          },
          {
            path: 'assets/latest',
            reason: 'The entry is a link.',
            skipped: true,
          },
          {
            path: 'assets/logo.png',
            reason: 'The source changed during the transfer.',
            skipped: false,
          },
        ],
      }),
    )
    await expect(bar(page)).toContainText('2 skipped. 1 failed.')
    expect(await editor(page).boundingBox()).toEqual(before)
    await bar(page)
      .getByRole('button', { name: /^Upload finished/ })
      .click()
    const list = page.getByRole('list', { name: 'Skipped and failed items' })
    await expect(list).toContainText('assets/.git')
    await expect(list).toContainText('assets/latest')
    await expect(list).toContainText('assets/logo.png')
    await capture('report')
  })
}
