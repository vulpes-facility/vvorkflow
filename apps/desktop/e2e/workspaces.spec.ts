import { expect, test, type Page } from '@playwright/test'
import { tabToControl } from './keyboard.js'

// The tabs of the workspaces: they come back with their workspace, the
// window keeps drafts without writing files, and the Welcome tab and
// the Explorer have the actions of the workspaces (docs/architecture.md,
// "Workspaces").
declare global {
  interface Window {
    /** The kept tabs of each sample workspace (`fixtures/workspaces.ts`). */
    savedWorkspaces?: Record<
      string,
      {
        groups: {
          tabs: {
            kind: string
            path?: string
            editor?: { draft?: { text: string } }
          }[]
          active?: number
        }[]
      }
    >
    refuseWorkspaceSave?: string
    removedProjects?: string[]
    shownTerminals?: string[]
    endedTerminals?: string[]
    /** The time that the open of a recent workspace takes, in ms. */
    openDelay?: number
    /** Each text of the status region of the status bar, with its time. */
    statusTexts?: { time: number; text: string }[]
    /** The time of the last click. */
    clickedAt?: number
  }
}

const story = (id: string) =>
  `/iframe.html?id=screens-workbench--${id}&viewMode=story&globals=a11y.manual:!true`

const vvorkflow = '~/code/vvorkflow.vvorkflow-workspace'
const tab = (page: Page, name: string | RegExp) =>
  page.getByRole('tab', { name, exact: typeof name === 'string' })
const readme = (page: Page) => tab(page, 'README.md')
const scratch = (page: Page) => tab(page, 'scratch.md')
const agent = (page: Page) => tab(page, /^codex feat\/explorer/)
const shell = (page: Page) => tab(page, /^zsh feat\/terminal-tabs/)

/** Opens a recent workspace from the Welcome tab. */
async function openRecent(page: Page, name: string) {
  await tab(page, 'Welcome').click()
  await page
    .getByRole('region', { name: 'Recent' })
    .getByRole('button', { name: new RegExp(`^${name}`) })
    .click()
}

test.beforeEach(async ({ page }) => {
  await page.goto(story('workspaces'))
  await expect(readme(page)).toBeVisible()
})

test('the tabs of a workspace come back with it, and the tabs of no workspace stay', async ({
  page,
}) => {
  // The kept tabs, and each session of the workspace, have tabs.
  await expect(agent(page)).toBeVisible()
  await expect(shell(page)).toBeVisible()
  await page.getByRole('treeitem', { name: /^scratch\.md/ }).dblclick()
  await expect(scratch(page)).toHaveAttribute('aria-selected', 'true')

  await openRecent(page, 'atlas-api')
  await expect(readme(page)).toHaveCount(0)
  await expect(agent(page)).toHaveCount(0)
  await expect(shell(page)).toHaveCount(0)
  await expect(scratch(page)).toBeVisible()
  await expect(tab(page, 'Welcome')).toBeVisible()
  const saved = await page.evaluate(
    (key) => window.savedWorkspaces?.[key],
    vvorkflow,
  )
  expect(saved?.groups[0]?.tabs.map((kept) => kept.kind)).toEqual([
    'file',
    'terminal',
    'terminal',
    'file',
  ])

  await openRecent(page, 'vvorkflow')
  await expect(readme(page)).toBeVisible()
  await expect(agent(page)).toBeVisible()
  await expect(shell(page)).toBeVisible()
  await expect(scratch(page)).toHaveAttribute('aria-selected', 'true')
})

test('a workspace restores the current Markdown view of the same tab', async ({
  page,
}) => {
  await readme(page).click()
  const editor = page.getByRole('textbox', { name: 'README.md' })
  const preview = page.getByRole('region', { name: 'Markdown preview' })
  const kind = () =>
    page.evaluate(
      (key) =>
        window.savedWorkspaces?.[key]?.groups[0]?.tabs.find(
          (tab) => tab.path === 'README.md',
        )?.kind,
      vvorkflow,
    )
  await expect.poll(kind).toBe('file')
  await editor.press('Control+Shift+v')
  await expect(preview).toBeFocused()
  await expect.poll(kind).toBe('preview')
  await openRecent(page, 'atlas-api')
  await expect(tab(page, 'README.md (preview)')).toHaveCount(0)
  await openRecent(page, 'vvorkflow')
  await expect(tab(page, 'README.md (preview)')).toBeVisible()
  await expect(preview).toContainText('Job queue')
  await preview.press('Control+Shift+v')
  await expect(editor).toBeFocused()
  await expect.poll(kind).toBe('file')
})

test('a draft comes back with its workspace without changing the file', async ({
  page,
}) => {
  await readme(page).click()
  const editor = page.getByRole('textbox', { name: 'README.md' })
  const disk = () =>
    page.evaluate(
      async () =>
        (
          await window.sampleFiles!.read(
            '~/code/vvorkflow.terminal-tabs',
            'README.md',
          )
        ).text,
    )
  const original = await disk()
  await editor.click()
  await page.keyboard.type('Keep this edit.')
  await expect(readme(page)).toHaveAccessibleDescription('Unsaved changes')
  await openRecent(page, 'atlas-api')
  await expect(scratch(page)).toBeVisible()
  await expect(readme(page)).toHaveCount(0)
  expect(await disk()).toBe(original)
  await openRecent(page, 'vvorkflow')
  await readme(page).click()
  await expect(editor).toContainText('Keep this edit.')
  await expect(readme(page)).toHaveAccessibleDescription('Unsaved changes')
  await editor.press('Meta+z')
  await expect(editor).not.toContainText('Keep this edit.')
  await editor.press('Meta+Shift+z')
  await expect(editor).toContainText('Keep this edit.')
  await page.keyboard.press('Meta+w')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Do not save' }).click()
  await openRecent(page, 'atlas-api')
  await openRecent(page, 'vvorkflow')
  await expect(readme(page)).toHaveCount(0)
  expect(await disk()).toBe(original)
})

test('closing a restored background diff asks before it drops a draft', async ({
  page,
}) => {
  await readme(page).focus()
  await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: 'Open changes' }).click()
  const diff = tab(page, 'README.md (changes)')
  const editor = page.getByRole('textbox', { name: 'README.md', exact: true })
  await editor.click()
  await page.keyboard.type('Draft in diff.')
  await expect(diff).toHaveAccessibleDescription('Unsaved changes')
  // The tab of the file shows the same text, so its close asks nothing, and
  // the diff keeps the draft.
  await expect(readme(page)).toHaveAccessibleDescription('Unsaved changes')
  await readme(page).getByTitle('Close README.md').click()
  await expect(readme(page)).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await agent(page).click()
  await openRecent(page, 'atlas-api')
  await expect(diff).toHaveCount(0)
  await openRecent(page, 'vvorkflow')
  await expect(agent(page)).toHaveAttribute('aria-selected', 'true')
  await expect(diff).toHaveAttribute('aria-selected', 'false')
  await expect(diff).toHaveAccessibleDescription('Unsaved changes')
  await diff.getByTitle('Close README.md (changes)').click()
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await diff.click()
  await expect(editor).toContainText('Draft in diff.')
  await editor.press('Meta+z')
  await expect(editor).not.toContainText('Draft in diff.')
})

test('a restored draft keeps its original disk version', async ({ page }) => {
  await readme(page).click()
  const editor = page.getByRole('textbox', { name: 'README.md' })
  await editor.click()
  await page.keyboard.type('Keep this edit.')
  await openRecent(page, 'atlas-api')
  await expect(scratch(page)).toBeVisible()
  await page.evaluate(() =>
    window.sampleFiles!.change('README.md', 'Outside edit.'),
  )
  await openRecent(page, 'vvorkflow')
  await readme(page).click()
  await expect(editor).toContainText('Keep this edit.')
  await expect(notice(page).getByRole('status')).toHaveText(
    /^README.md changed on the disk/,
  )
  await editor.press('Meta+s')
  await expect(
    page.getByRole('dialog', { name: /README.md changed/ }),
  ).toBeVisible()
})

test('the close of a terminal tab asks first, and ends its terminal', async ({
  page,
}) => {
  const close = async () => {
    await shell(page).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Close', exact: true }).click()
  }
  const question = page.getByRole('dialog', { name: /^End the terminal zsh/ })
  const ended = () => page.evaluate(() => window.endedTerminals ?? [])

  await close()
  await question.getByRole('button', { name: 'Cancel' }).click()
  await expect(question).toBeHidden()
  await expect(shell(page)).toBeVisible()
  expect(await ended()).toEqual([])

  await close()
  await question.getByRole('button', { name: 'End terminal' }).click()
  await expect(question).toBeHidden()
  await expect(shell(page)).toHaveCount(0)
  expect(await ended()).toHaveLength(1)
})

test('Remove from workspace is in the menu of a project', async ({ page }) => {
  const project = page.getByRole('treeitem', { name: /^vvorkflow/ }).first()
  await project.click({ button: 'right' })
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem')).toHaveText(['Remove from workspace'])
  await menu.getByRole('menuitem', { name: 'Remove from workspace' }).click()
  expect(await page.evaluate(() => window.removedProjects)).toEqual([
    'vvorkflow',
  ])
})

test('the Welcome tab shows the recent workspaces and the terminals of no workspace', async ({
  page,
}) => {
  await page.goto(story('recent-workspaces'))
  const welcome = page.getByRole('region', { name: 'Welcome' })
  const recent = welcome.getByRole('region', { name: 'Recent' })
  await expect(recent.getByRole('button')).toHaveText([
    /^vvorkflow~\/code\/vvorkflow\.vvorkflow-workspace$/,
    /^atlas-api~\/code\/atlas-api$/,
  ])
  await expect(
    welcome.getByRole('button', { name: 'Open workspace…' }),
  ).toBeVisible()
  await welcome
    .getByRole('region', { name: 'Terminals' })
    .getByRole('button', { name: /^codex feat\/explorer/ })
    .click()
  await expect(
    page.getByRole('textbox', { name: 'Terminal input' }),
  ).toBeFocused()
  expect(await page.evaluate(() => window.shownTerminals)).toEqual([
    'agent-explorer',
  ])
})

test('Backspace and Delete never close a focused tab or discard edits', async ({
  page,
}) => {
  await readme(page).click()
  const editor = page.getByRole('textbox', { name: 'README.md' })
  await editor.press('Control+Home')
  await page.keyboard.type('DraftX')
  await editor.press('Backspace')
  await expect(editor).toContainText('Draft')
  await expect(editor).not.toContainText('DraftX')
  for (const target of [readme(page), shell(page)]) {
    await target.focus()
    for (const key of ['Backspace', 'Delete']) {
      await page.keyboard.press(key)
      await expect(target).toBeFocused({ timeout: 1000 })
      await expect(page.getByRole('dialog')).toHaveCount(0)
    }
  }
  await expect(readme(page)).toHaveAccessibleDescription('Unsaved changes')
  await expect(editor).toContainText('Draft')
})

test('a language mode belongs to its tab and workspace', async ({ page }) => {
  await readme(page).click()
  const status = page.getByRole('contentinfo')
  await status.getByRole('button', { name: /Markdown/ }).click()
  await page.getByRole('option', { name: 'Plain Text' }).click()
  await openRecent(page, 'atlas-api')
  await scratch(page).click()
  await expect(status.getByRole('button', { name: /Markdown/ })).toBeVisible()
  await openRecent(page, 'vvorkflow')
  await readme(page).click()
  await expect(status.getByRole('button', { name: /Plain Text/ })).toBeVisible()
})

// The notices of the workbench are in the status bar
// (docs/conventions/design.md, "Shell", item 8).
const notice = (page: Page) => page.locator('[data-slot="status-notice"]')
const refused = 'Workspace backup failed. The engine refused the write.'
/** The editor area and the status bar, which a notice never moves. */
const layout = (page: Page) =>
  Promise.all(
    [
      page.getByRole('main', { name: 'Editor' }),
      page.locator('[data-region="status-bar"]'),
    ].map((region) => region.boundingBox()),
  )
/** The draft of README.md in the last backup of the workspace. */
const backup = (page: Page) =>
  page.evaluate(
    (key) =>
      window.savedWorkspaces?.[key]?.groups
        .flatMap((group) => group.tabs)
        .find((kept) => kept.path === 'README.md')?.editor?.draft?.text,
    vvorkflow,
  )
/** Opens README.md with the cursor at its end, with fake timers. */
async function openReadme(page: Page) {
  await page.clock.install()
  await page.reload()
  // The title, not the middle of the tab: with the clock stopped, a narrow
  // tab can have its close icon in the middle.
  await readme(page).getByText('README.md', { exact: true }).click()
  const editor = page.getByRole('textbox', { name: 'README.md' })
  await editor.click()
  await editor.press('ControlOrMeta+End')
  return editor
}
/** Moves to the text of the notice with the keyboard, which shows all of it. */
async function readFullText(page: Page) {
  await notice(page).getByRole('button', { name: 'Retry' }).focus()
  await tabToControl(page, true)
  await expect(
    notice(page).getByRole('button', { name: refused }),
  ).toBeFocused()
  await expect(page.locator('[data-slot="tooltip-content"]')).toHaveText(
    refused,
  )
}
/** Refuses the backups, types, and lets the backup timer run. */
async function failBackup(page: Page, text: string) {
  // Finish any pending cursor backup before refusing the edit. Otherwise
  // it can fail between enabling the refusal and inserting the text.
  await page.clock.runFor(1000)
  await page.evaluate((reason) => {
    window.refuseWorkspaceSave = reason
  }, 'The engine refused the write.')
  await page.keyboard.insertText(text)
  await page.clock.runFor(1000)
  await expect(notice(page).getByRole('alert')).toHaveText(refused)
}

test('an automatic backup during a composition keeps the composed text and shows no notice', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'CDP requires Chromium.')
  await openReadme(page)
  const client = await page.context().newCDPSession(page)
  const compose = (text: string) =>
    client.send('Input.imeSetComposition', {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    })
  // The backup timer runs while the composition stays open.
  await compose('ㅎ')
  await compose('하')
  await compose('한')
  await page.clock.runFor(1000)
  await expect.poll(() => backup(page)).toMatch(/한$/)
  await expect(page.getByText(/backup failed/i)).toHaveCount(0)
  await client.send('Input.insertText', { text: '한' })
  await compose('ㄱ')
  await compose('글')
  await client.send('Input.insertText', { text: '글' })
  await page.clock.runFor(1000)
  await expect.poll(() => backup(page)).toMatch(/한글$/)
  await expect(page.getByText(/backup failed/i)).toHaveCount(0)
})

const bell = (page: Page) =>
  page.getByRole('button', { name: /^Notifications/ })
const recent = (page: Page) =>
  page.getByRole('list', { name: 'Recent notices' })
const clearAll = (page: Page) =>
  page.getByRole('button', { name: 'Clear all', exact: true })

test('notifications keep the full text in order and copy one message at a time', async ({
  page,
}) => {
  await page.goto(story('notifications'))
  await expect(readme(page)).toBeVisible()
  await expect(bell(page)).toHaveAccessibleName(
    'Notifications, 2 unseen errors',
  )
  const before = await layout(page)
  const button = await bell(page).boundingBox()
  await bell(page).click()
  await expect(bell(page)).toHaveAccessibleName('Notifications')
  expect(await bell(page).boundingBox()).toEqual(button)
  expect(await layout(page)).toEqual(before)
  const entries = recent(page).getByRole('listitem')
  await expect(entries).toHaveCount(3)
  await expect(entries).toContainText(['Terminal', 'Workspace', 'Engine'])
  await expect(entries.locator('time[datetime]')).toHaveCount(3)
  await expect(entries.nth(1)).toContainText(
    /Cannot read .* until the file is valid again\./,
  )
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          if (window.copied) throw new Error('Clipboard unavailable')
          window.copied = [text]
        },
      },
    })
  })
  const copy = entries.getByRole('button', { name: 'Copy' })
  await copy.first().click()
  await expect(entries.first().getByRole('status')).toHaveText('Copied')
  expect(await page.evaluate(() => window.copied)).toEqual([
    'Cannot restore the terminal session.\nThe engine did not answer.',
  ])
  await copy.nth(1).click()
  await expect(entries.nth(1).getByRole('alert')).toHaveText(
    'Clipboard unavailable',
  )
  await expect(entries.first().getByRole('status')).toBeEmpty()
  await page.getByRole('button', { name: 'Close notifications' }).click()
  await expect(recent(page)).toBeHidden()
  await expect(bell(page)).toHaveAccessibleName('Notifications')
  await expect(notice(page).getByRole('status')).toHaveText('Reconnecting…')
  expect(await layout(page)).toEqual(before)
})

test('removing one notice keeps focus on the next entry, the previous entry or the empty list', async ({
  page,
}) => {
  await page.goto(story('notifications'))
  await expect(readme(page)).toBeVisible()
  const before = await layout(page)
  await bell(page).press('Enter')
  await expect(
    page.getByRole('button', { name: 'Close notifications' }),
  ).toBeFocused()
  const entries = recent(page).getByRole('listitem')
  await entries
    .nth(1)
    .getByRole('button', { name: 'Remove Workspace notification (2 of 3)' })
    .press('Enter')
  await expect(entries).toContainText(['Terminal', 'Engine'])
  await expect(entries.last()).toBeFocused()
  await tabToControl(page)
  await expect(
    entries.last().getByRole('button', { name: 'Copy' }),
  ).toBeFocused()
  await tabToControl(page)
  await expect(
    entries
      .last()
      .getByRole('button', { name: 'Remove Engine notification (2 of 2)' }),
  ).toBeFocused()
  await page.keyboard.press('Space')
  await expect(entries).toHaveCount(1)
  await expect(entries).toBeFocused()
  await entries
    .getByRole('button', { name: 'Remove Terminal notification (1 of 1)' })
    .click()
  await expect(page.getByText('No notifications yet.')).toBeFocused()
  await expect(clearAll(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(bell(page)).toBeFocused()
  await expect(bell(page)).toHaveAccessibleName('Notifications')
  expect(await layout(page)).toEqual(before)

  // A redraw leaves the list empty. Selecting the live notice opens it again.
  await bell(page).press('Enter')
  await expect(page.getByText('No notifications yet.')).toBeVisible()
  await page.keyboard.press('Escape')
  await notice(page)
    .getByRole('button', { name: 'Reconnecting…' })
    .press('Enter')
  await expect(entries).toHaveCount(1)
  await expect(entries).toContainText('Reconnecting…')
  await expect(entries).toBeFocused()
  expect(await layout(page)).toEqual(before)
})

test('Clear all keeps live actions and the next identical failure counts as unseen', async ({
  page,
}) => {
  await openReadme(page)
  const before = await layout(page)
  await failBackup(page, 'Keep this edit.')
  await expect(bell(page)).toHaveAccessibleName('Notifications, 1 unseen error')
  const retry = notice(page).getByRole('button', { name: 'Retry' })
  await retry.click()
  await expect(bell(page)).toHaveAccessibleName(
    'Notifications, 2 unseen errors',
  )
  await bell(page).click()
  const entries = recent(page).getByRole('listitem')
  await expect(entries).toContainText([refused, refused])
  await clearAll(page).press('Enter')
  await expect(page.getByText('No notifications yet.')).toBeFocused()
  await expect(clearAll(page)).toHaveCount(0)
  await expect(recent(page)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(bell(page)).toHaveAccessibleName('Notifications')
  await expect(notice(page).getByRole('alert')).toHaveText(refused)
  await expect(
    notice(page).getByRole('button', { name: 'Dismiss' }),
  ).toBeVisible()
  await retry.click()
  await expect(bell(page)).toHaveAccessibleName('Notifications, 1 unseen error')
  await bell(page).click()
  await expect(entries).toHaveCount(1)
  await expect(entries).toContainText(refused)
  expect(await layout(page)).toEqual(before)
})

test('the current notice opens its entry in a narrow window and Escape returns to the notice', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 256 })
  await page.goto(story('notifications'))
  await expect(readme(page)).toBeVisible()
  const before = await layout(page)
  const current = notice(page).getByRole('button', { name: 'Reconnecting…' })
  await current.press('Enter')
  const entry = recent(page).getByRole('listitem').last()
  await expect(entry).toHaveText(/Reconnecting…/)
  await expect(entry).toBeFocused()
  await expect(entry).toBeInViewport({ ratio: 0.98 })
  await expect(bell(page)).toHaveAccessibleName('Notifications')
  expect(await layout(page)).toEqual(before)
  await page.keyboard.press('Escape')
  await expect(current).toBeFocused()
  await expect(recent(page)).toBeHidden()
  expect(await layout(page)).toEqual(before)
})

test('notifications start empty and keep dismissed failures only in this window', async ({
  page,
}) => {
  await openReadme(page)
  const before = await layout(page)
  await expect(bell(page)).toHaveAccessibleName('Notifications')
  await bell(page).click()
  await expect(page.getByText('No notifications yet.')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('textbox', { name: 'README.md' }).focus()
  await failBackup(page, 'One more edit.')
  await expect(bell(page)).toHaveAccessibleName('Notifications, 1 unseen error')
  await notice(page).getByRole('button', { name: refused }).click()
  await expect(recent(page).getByRole('listitem')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(
    notice(page).getByRole('button', { name: 'Retry' }),
  ).toBeVisible()
  await notice(page).getByRole('button', { name: 'Dismiss' }).click()
  await bell(page).click()
  await expect(recent(page)).toContainText(refused)
  expect(await layout(page)).toEqual(before)
  await page.reload()
  await bell(page).click()
  await expect(page.getByText('No notifications yet.')).toBeVisible()
})

test('a refused backup shows its notice in the status bar without moving the editor area, and Retry keeps the edit', async ({
  page,
}) => {
  await openReadme(page)
  const before = await layout(page)
  await failBackup(page, 'Keep this edit.')
  const text = notice(page).getByRole('button', { name: refused })
  await expect(text).toBeVisible()
  expect(await layout(page)).toEqual(before)
  expect(await backup(page)).toBeUndefined()

  for (const name of ['Retry', 'Dismiss']) {
    const box = await notice(page).getByRole('button', { name }).boundingBox()
    expect(box!.width).toBeGreaterThanOrEqual(24)
    expect(box!.height).toBeGreaterThanOrEqual(24)
  }
  // The keyboard reaches the full text and the actions.
  const retry = notice(page).getByRole('button', { name: 'Retry' })
  await readFullText(page)
  await tabToControl(page)
  await expect(retry).toBeFocused()
  await page.evaluate(() => {
    window.refuseWorkspaceSave = undefined
  })
  await page.keyboard.press('Enter')
  await expect(notice(page).getByRole('alert')).toHaveText('')
  await expect(notice(page).getByRole('button')).toHaveCount(0)
  expect(await backup(page)).toMatch(/Keep this edit\.$/)
  expect(await layout(page)).toEqual(before)

  // Dismiss hides the notice until the next failure.
  await failBackup(page, ' Again.')
  await notice(page).getByRole('button', { name: 'Dismiss' }).click()
  await expect(notice(page).getByRole('button')).toHaveCount(0)
  expect(await layout(page)).toEqual(before)
})

test('in a narrow window a notice cuts its text, keeps its actions whole and never adds a row', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 480 })
  await openReadme(page)
  const before = await layout(page)
  await failBackup(page, 'Keep this edit.')
  expect(await layout(page)).toEqual(before)
  const text = notice(page).getByRole('button', { name: refused })
  expect(
    await text
      .locator('span')
      .evaluate((span) => span.scrollWidth > span.clientWidth),
  ).toBe(true)
  for (const name of ['Retry', 'Dismiss']) {
    const box = await notice(page).getByRole('button', { name }).boundingBox()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(320)
    expect(box!.width).toBeGreaterThanOrEqual(24)
  }
  await readFullText(page)
})

test('in a narrow window a notice hides the items that it covers, whole, and its icon shows all of its text', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 256 })
  await page.goto(story('notice'))
  const message = notice(page).getByRole('alert')
  await expect(message).toHaveText(/^Cannot read/)
  const full = (await message.textContent())!
  const text = notice(page).getByRole('button', { name: full })
  // The text has no room: the icon is the visible part of the same button.
  expect(
    await text
      .locator('span')
      .evaluate((span) => span.clientWidth < span.scrollWidth),
  ).toBe(true)
  const covered = await page.evaluate(() => {
    const notice = document
      .querySelector('[data-slot="status-notice"] > div')!
      .getBoundingClientRect()
    const items = document.querySelectorAll(
      '[data-region="status-bar"] > div > :is(button, span)',
    )
    return [...items].map((item) => {
      const box = item.getBoundingClientRect()
      return {
        label: item.textContent,
        under: box.right > notice.left + 0.5 && box.left < notice.right - 0.5,
        hidden: getComputedStyle(item).visibility === 'hidden',
      }
    })
  })
  expect(covered.some((item) => item.under)).toBe(true)
  for (const item of covered) expect(item.hidden, item.label!).toBe(item.under)
  await text.locator('svg').hover()
  await expect(page.locator('[data-slot="tooltip-content"]')).toHaveText(full)
})

test('a problem with the workspace file shows in the status bar and leaves the editor area where it was', async ({
  page,
}) => {
  const before = await layout(page)
  await page.goto(story('notice'))
  await expect(readme(page)).toBeVisible()
  await expect(notice(page).getByRole('alert')).toHaveText(/^Cannot read/)
  await expect(
    notice(page).getByRole('button', { name: 'Retry' }),
  ).toBeVisible()
  expect(await layout(page)).toEqual(before)
})

// A switch of the workspace shows its progress in the status bar only after
// 300 ms (docs/architecture/workspaces.md, "Workspace switches").
test('a slow switch shows its progress in the status bar after 300 ms until it ends, and a fast one shows nothing', async ({
  page,
}) => {
  const editor = page.getByRole('main', { name: 'Editor' })
  const status = notice(page).getByRole('status')
  const before = await layout(page)
  await page.evaluate(() => {
    const texts: { time: number; text: string }[] = []
    window.statusTexts = texts
    const region = document.querySelector(
      '[data-slot="status-notice"] [role="status"]',
    )!
    new MutationObserver(() =>
      texts.push({ time: performance.now(), text: region.textContent ?? '' }),
    ).observe(region, { childList: true, characterData: true, subtree: true })
    document.addEventListener(
      'click',
      () => {
        window.clickedAt = performance.now()
      },
      true,
    )
  })
  const opening = async () => {
    const texts = await page.evaluate(() => window.statusTexts ?? [])
    return texts.filter(({ text }) => text.startsWith('Opening'))
  }

  // A fast switch never shows its progress.
  await openRecent(page, 'atlas-api')
  await expect(readme(page)).toHaveCount(0)
  await page.waitForTimeout(600)
  expect(await opening()).toEqual([])

  await page.evaluate(() => {
    window.openDelay = 1500
  })
  await openRecent(page, 'vvorkflow')
  await expect(status).toHaveText('Opening vvorkflow…')
  await expect(
    notice(page).getByRole('button', { name: 'Opening vvorkflow…' }),
  ).toBeVisible()
  await expect(editor).toHaveAttribute('aria-busy', 'true')
  expect(await layout(page)).toEqual(before)

  await expect(readme(page)).toBeVisible()
  await expect(status).toBeEmpty()
  await expect(editor).not.toHaveAttribute('aria-busy')
  const shown = await opening()
  const clickedAt = await page.evaluate(() => window.clickedAt!)
  expect(shown.map(({ text }) => text)).toEqual(['Opening vvorkflow…'])
  expect(shown[0]!.time - clickedAt).toBeGreaterThanOrEqual(300)
})

// The Explorer and the Search view keep their state in the workspace while
// another view of the side bar shows.
test('the Explorer and the Search view keep their state while another view shows', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--files-in-workspace&viewMode=story&globals=a11y.manual:!true',
  )
  const folder = page.getByRole('treeitem', { name: /^apps/ })
  await expect(folder).toHaveAttribute('aria-expanded', 'false')
  await folder.click()
  await expect(folder).toHaveAttribute('aria-expanded', 'true')
  await page.getByRole('tab', { name: 'Search' }).click()
  const field = page.getByRole('searchbox', { name: 'Search text' })
  await field.fill('RETRY_DELAY_MS')

  await page.getByRole('tab', { name: 'Explorer' }).click()
  await expect(folder).toHaveAttribute('aria-expanded', 'true')
  await page.getByRole('tab', { name: 'Search' }).click()
  await expect(field).toHaveValue('RETRY_DELAY_MS')
})
