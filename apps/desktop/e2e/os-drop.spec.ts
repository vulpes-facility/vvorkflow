import { expect, test, type Locator, type Page } from '@playwright/test'

// Files and folders that the user drops from the system on a window
// (docs/architecture/workbench.md, "Drops from the system"). The stories
// give a drag as the app core does (`fixtures/file-drops.ts`).
const story = (id: string) =>
  `/iframe.html?id=screens-workbench--${id}&viewMode=story&globals=a11y.manual:!true`
const worktree = '~/code/vvorkflow.terminal-tabs'

type Recorded = {
  inspectedDrops?: { paths: string[]; forCopy: boolean }[]
  cancelledDrops?: string[][]
  droppedCopies?: { sources: string[]; worktree: string; folder: string }[]
  addedFolders?: string[]
  terminalInput?: string[]
}

/** Sends a drag of `paths` that enters at the middle of `target`, and drops there. */
async function drag(page: Page, target: Locator, paths: string[], drop = true) {
  const box = (await target.boundingBox())!
  await page.evaluate(
    ({ x, y, paths, drop }) => {
      const send = (window as unknown as { dragFiles: (drag: object) => void })
        .dragFiles
      send({ type: 'enter', paths, x, y })
      send({ type: 'over', x, y })
      if (drop) send({ type: 'drop', paths, x, y })
    },
    { x: box.x + box.width / 2, y: box.y + box.height / 2, paths, drop },
  )
}

const recorded = (page: Page) =>
  page.evaluate((): Recorded => {
    const {
      inspectedDrops,
      cancelledDrops,
      droppedCopies,
      addedFolders,
      terminalInput,
    } = window as unknown as Recorded
    return {
      inspectedDrops,
      cancelledDrops,
      droppedCopies,
      addedFolders,
      terminalInput,
    }
  })

test('a file of a worktree opens where it drops, and a file of no worktree offers its folder', async ({
  page,
}) => {
  await page.goto(story('files'))
  const editor = page.getByRole('main', { name: 'Editor' })
  const before = await editor.boundingBox()
  await drag(page, editor, [`${worktree}/README.md`], false)
  const hint = page.getByText('Open files or a folder', { exact: true })
  await expect(hint).toBeVisible()
  expect((await recorded(page)).inspectedDrops).toBeUndefined()
  // The highlight covers the editor area, and never moves it.
  expect(await editor.boundingBox()).toEqual(before)
  await page.evaluate(() =>
    (window as unknown as { dragFiles: (drag: object) => void }).dragFiles({
      type: 'leave',
    }),
  )
  await expect(hint).toBeHidden()
  expect(await editor.boundingBox()).toEqual(before)

  // An enter with no paths, as on macOS and Wayland, takes the paths of the
  // drop.
  await drag(page, editor, [], false)
  await expect(hint).toBeVisible()
  expect((await recorded(page)).inspectedDrops).toBeUndefined()
  const box = (await editor.boundingBox())!
  await page.evaluate(
    ({ x, y, paths }) => {
      const send = (window as unknown as { dragFiles: (drag: object) => void })
        .dragFiles
      send({ type: 'drop', paths, x, y })
    },
    {
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
      paths: [`${worktree}/README.md`],
    },
  )
  await expect(
    page.getByRole('tab', { name: 'README.md', exact: true }),
  ).toHaveAttribute('aria-selected', 'true')
  await expect(hint).toBeHidden()
  expect((await recorded(page)).inspectedDrops).toEqual([
    { paths: [`${worktree}/README.md`], forCopy: false },
  ])

  await drag(page, editor, ['/home/kim/notes.txt'])
  const status = page.locator('footer[aria-label="Status"]')
  await expect(status).toContainText(
    'notes.txt is not in a folder of this workspace.',
  )
  await status.getByRole('button', { name: 'Add folder' }).click()
  expect((await recorded(page)).addedFolders).toEqual(['/home/kim'])
})

test('a drop on a folder of the Explorer copies into it after one question', async ({
  page,
}) => {
  await page.goto(story('files'))
  const row = page.getByRole('treeitem', { name: /^apps\b/ })
  await drag(page, row, ['/home/kim/notes.txt'], false)
  await expect(page.getByText('Copy into apps', { exact: true })).toBeVisible()
  expect((await recorded(page)).inspectedDrops).toBeUndefined()
  await drag(page, row, ['/home/kim/notes.txt'])
  const dialog = page.getByRole('dialog', { name: 'Copy 1 item into apps?' })
  await expect(dialog).toContainText('notes.txt')
  // The open question takes no other drop.
  await drag(page, page.getByRole('main', { name: 'Editor' }), [
    `${worktree}/README.md`,
  ])
  await expect(page.getByRole('tab', { name: 'README.md' })).toHaveCount(0)
  expect((await recorded(page)).inspectedDrops).toEqual([
    { paths: ['/home/kim/notes.txt'], forCopy: true },
  ])
  await dialog.getByRole('button', { name: 'Copy', exact: true }).click()
  await expect(dialog).toBeHidden()
  expect((await recorded(page)).droppedCopies).toEqual([
    { sources: ['/home/kim/notes.txt'], worktree, folder: 'apps' },
  ])
})

test('Cancel and Escape release the sources without a copy', async ({
  page,
}) => {
  await page.goto(story('files'))
  const row = page.getByRole('treeitem', { name: /^apps\b/ })
  const dialog = page.getByRole('dialog', { name: 'Copy 1 item into apps?' })
  await drag(page, row, ['/first.txt'])
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  // The title clears before the overlay stops taking drops on the row.
  await expect(page.locator('[data-slot="dialog-overlay"]')).toHaveCount(0)
  await drag(page, row, ['/second.txt'])
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  expect((await recorded(page)).cancelledDrops).toEqual([
    ['/first.txt'],
    ['/second.txt'],
  ])
  expect((await recorded(page)).droppedCopies).toBeUndefined()
})

test('below the rows of the Explorer, a dropped folder opens or joins the workspace, and a file does nothing', async ({
  page,
}) => {
  await page.goto(story('files'))
  await page.getByRole('treeitem', { name: /^apps\b/ }).waitFor()
  const explorer = page.getByRole('region', { name: 'Explorer content' })
  const box = (await explorer.boundingBox())!
  await page.evaluate(
    ({ x, y }) => {
      const send = (window as unknown as { dragFiles: (drag: object) => void })
        .dragFiles
      for (const paths of [['/home/kim/notes.txt'], ['/home/kim/designs']]) {
        send({ type: 'enter', paths, x, y })
        send({ type: 'drop', paths, x, y })
      }
    },
    { x: box.x + box.width / 2, y: box.y + box.height - 4 },
  )
  await expect
    .poll(async () => (await recorded(page)).addedFolders)
    .toEqual(['/home/kim/designs'])
})

test('a drop on a terminal pastes the paths in the quotes of its shell', async ({
  page,
}) => {
  await page.goto(story('terminal'))
  const terminal = page.locator('[data-drop-zone="terminal"]').first()
  await terminal.locator('.xterm-screen').waitFor()
  await page.evaluate(() => {
    ;(window as unknown as Recorded).terminalInput = []
  })
  await drag(page, terminal, ['/home/kim/my notes.txt', '/home/kim/a.md'])
  await expect
    .poll(async () => (await recorded(page)).terminalInput?.join(''))
    .toContain(`'/home/kim/my notes.txt' '/home/kim/a.md' `)
  expect((await recorded(page)).inspectedDrops).toEqual([
    { paths: ['/home/kim/my notes.txt', '/home/kim/a.md'], forCopy: false },
  ])
})

test('a drop on an agent pastes the paths as Terminal.app drops them', async ({
  page,
}) => {
  await page.goto(story('terminal'))
  await page.getByRole('tab', { name: /^codex/ }).click()
  const terminal = page.locator('[data-drop-zone="terminal"]:visible')
  await terminal.locator('.xterm-screen').waitFor()
  await page.evaluate(() => {
    ;(window as unknown as Recorded).terminalInput = []
  })
  await drag(page, terminal, ['/home/kim/my notes.txt', '/home/kim/a.md'])
  await expect
    .poll(async () => (await recorded(page)).terminalInput?.join(''))
    .toContain('/home/kim/my\\ notes.txt /home/kim/a.md ')
})
