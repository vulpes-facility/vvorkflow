import { expect, test, type Locator, type Page } from '@playwright/test'
import { groups } from './tab-strip.js'
import { tabToControl } from './keyboard.js'
import { audit } from './screen-checks.js'

// A text file of the Explorer in a tab of the editor area: the edits, the
// saves, the conflicts, and the close with unsaved edits
// (docs/architecture.md, "Files", "Text").
declare global {
  interface Window {
    /** The sample files of the story (`fixtures/files.ts`). */
    sampleFiles?: {
      convertOffice: (worktree: string, path: string) => Promise<Uint8Array>
      read: (worktree: string, path: string) => Promise<{ text: string }>
      write: (...args: string[]) => Promise<unknown>
      change: (path: string, text: string, watched?: boolean) => void
      setDocument: (path: string, data: Uint8Array) => void
      setImage: (worktree: string, path: string, present: boolean) => void
    }
    /** The links that the previews opened outside the app. */
    openedLinks?: string[]
    /** Lets a held write of the sample files go on. */
    finishWrite?: () => void
  }
}

const story =
  '/iframe.html?id=screens-workbench--files&viewMode=story&globals=a11y.manual:!true'
const worktree = '~/code/vvorkflow.terminal-tabs'

/** Opens `scratch.md` of the current worktree from the Explorer. */
async function openScratch(page: Page) {
  await page.goto(story)
  const row = page.getByRole('treeitem', { name: /^scratch\.md/ })
  await row.click()
  const editor = page.getByRole('textbox', { name: 'scratch.md' })
  await expect(editor).toContainText('# Job queue')
  return editor
}

/**
 * The tab of a file. A click in the Explorer opens a preview tab,
 * whose name ends with `, preview` until it keeps open (preview-tabs.spec.ts).
 */
const fileTab = (page: Page, name: string) =>
  page.getByRole('tab', {
    name: new RegExp(`^${name.replaceAll('.', '\\.')}(, preview)?$`),
  })
const tab = (page: Page) => fileTab(page, 'scratch.md')
const disk = (page: Page) =>
  page.evaluate(
    async (worktree) =>
      (await window.sampleFiles!.read(worktree, 'scratch.md')).text,
    worktree,
  )

for (const action of ['click', 'dblclick', 'Meta+ArrowDown'] as const) {
  test(`Explorer ${action} focuses the editor of a new, active or background tab`, async ({
    page,
  }) => {
    await page.goto(story)
    const row = page.getByRole('treeitem', { name: /^scratch\.md/ })
    const editor = page.getByRole('textbox', { name: 'scratch.md' })
    const open = () =>
      action === 'Meta+ArrowDown' ? row.press('Meta+ArrowDown') : row[action]()

    await open()
    await expect(editor).toBeFocused()
    await expect(tab(page)).toHaveAccessibleName(
      action === 'click' ? 'scratch.md, preview' : 'scratch.md',
    )
    await editor.press('End')
    await page.keyboard.type(' draft')
    for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowLeft')

    await open()
    await expect(editor).toBeFocused()
    await page.keyboard.type('plan')
    await expect(editor).toContainText('# Job queue plan')

    await page.getByRole('tab', { name: 'Welcome', exact: true }).click()
    await expect(editor).toBeHidden()
    await open()
    await expect(editor).toBeFocused()
    await expect(editor).toContainText('# Job queue plan')
    await expect(tab(page)).toHaveCount(1)
  })
}

// The browser turns the IME off for a key while the page reports a focus that
// is not editable (terminal-composition.spec.ts). CDP queues the press and the
// IME edits in order, as a busy renderer gets them.
test('a press on a tab gives its content the focus, and the editor the IME edits that follow', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'CDP requires Chromium.')
  const editor = await openScratch(page)
  await page.keyboard.press('Control+Home')
  // A tab without a text input gives the focus to its content area.
  await page.getByRole('tab', { name: 'Welcome', exact: true }).click()
  await expect(
    page
      .getByRole('tabpanel', { name: 'Welcome' })
      .getByRole('region', { name: 'Welcome' }),
  ).toBeFocused()
  const client = await page.context().newCDPSession(page)
  const box = (await tab(page).boundingBox())!
  const mouse = (type: 'mousePressed' | 'mouseReleased') =>
    client.send('Input.dispatchMouseEvent', {
      type,
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
      button: 'left',
      clickCount: 1,
    })
  const compose = (text: string) =>
    client.send('Input.imeSetComposition', {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    })
  const commit = (text: string) => client.send('Input.insertText', { text })
  await Promise.all([
    mouse('mousePressed'),
    mouse('mouseReleased'),
    compose('ㅎ'),
    compose('하'),
    compose('한'),
    commit('한'),
    compose('ㄱ'),
    compose('그'),
    compose('글'),
    commit('글'),
  ])
  await expect(editor).toBeFocused()
  await expect(editor).toContainText('한글# Job queue')
})

test('a right click on an open file returns focus to its Explorer row', async ({
  page,
}) => {
  const editor = await openScratch(page)
  await expect(editor).toBeFocused()
  const row = page.getByRole('treeitem', { name: /^scratch\.md/ })
  await row.click({ button: 'right' })
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(row).toBeFocused()
})

test('a file opens from the Explorer, and mod+S saves its edits', async ({
  page,
}) => {
  const editor = await openScratch(page)
  await expect(tab(page)).toHaveAccessibleName('scratch.md, preview')

  await expect(editor).toBeFocused()
  await page.keyboard.press('Control+Home')
  await page.keyboard.type('Draft. ')
  await expect(tab(page)).toHaveAccessibleDescription('Unsaved changes')
  await page.keyboard.press('Meta+S')
  await expect(tab(page)).toHaveAccessibleDescription('')
  expect(await disk(page)).toMatch(/^Draft\. # Job queue/)

  // The same file opens in the same tab.
  await page.getByRole('treeitem', { name: /^scratch\.md/ }).focus()
  await page.keyboard.press('Meta+ArrowDown')
  await expect(page.getByRole('tab', { name: /^scratch\.md/ })).toHaveCount(1)
})

test('a late read leaves focus where the user moved it', async ({ page }) => {
  await page.goto(story)
  const row = page.getByRole('treeitem', { name: /^scratch\.md/ })
  await row.waitFor()
  await page.evaluate(() => {
    const files = window.sampleFiles!
    const read = files.read.bind(files)
    const pending = new Promise<void>((resolve) =>
      window.addEventListener('finish-read', () => resolve(), { once: true }),
    )
    files.read = async (...args) => {
      await pending
      return read(...args)
    }
  })
  await row.press('Meta+ArrowDown')
  await expect(tab(page)).toBeVisible()
  await expect(row).not.toBeFocused()
  await row.focus()
  await page.evaluate(() => window.dispatchEvent(new Event('finish-read')))
  await expect(page.getByRole('textbox', { name: 'scratch.md' })).toBeVisible()
  await expect(row).toBeFocused()
})

test('a close with unsaved edits asks first, and keeps or drops them', async ({
  page,
}, testInfo) => {
  const editor = await openScratch(page)
  await editor.press('Control+Home')
  await page.keyboard.type('Lost? ')

  await page.keyboard.press('Meta+W')
  const dialog = page.getByRole('dialog', {
    name: 'Save the changes to scratch.md?',
  })
  await expect(dialog).toBeVisible()
  // The popup fades in, and its colors are final only after the animation.
  await page.evaluate(() =>
    Promise.allSettled(
      document.getAnimations().map((animation) => animation.finished),
    ),
  )
  const results = await audit(page).include('[role="dialog"]').analyze()
  expect(results.violations.map(({ id }) => id)).toEqual([])
  await page.screenshot({
    path: `screens/${testInfo.project.name}/unsaved-dialog.png`,
  })

  // Cancel keeps the tab and its edits, and the focus goes back.
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  await expect(editor).toBeFocused()
  await expect(tab(page)).toHaveAccessibleDescription('Unsaved changes')

  // Do not save drops them.
  await page.keyboard.press('Meta+W')
  await dialog.getByRole('button', { name: 'Do not save' }).click()
  await expect(tab(page)).toHaveCount(0)
  // The close dialog returns focus after the tab disappears.
  await expect(
    page.getByRole('tab', { name: 'Welcome', exact: true }),
  ).toBeFocused()
  expect(await disk(page)).toMatch(/^# Job queue/)

  // Save writes them, then closes the tab.
  await openScratchAgain(page)
  await page.keyboard.type('Kept. ')
  await page.keyboard.press('Meta+W')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(tab(page)).toHaveCount(0)
  expect(await disk(page)).toMatch(/^Kept\. # Job queue/)
})

async function openScratchAgain(page: Page) {
  await page.getByRole('treeitem', { name: /^scratch\.md/ }).focus()
  await page.keyboard.press('Meta+ArrowDown')
  const editor = page.getByRole('textbox', { name: 'scratch.md' })
  await editor.press('Control+Home')
}

test('the question before a close lists two unsaved files of the same name', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  await page.goto(story)
  // The main worktree has a README.md too.
  await page
    .getByRole('treeitem', {
      name: 'main , main worktree ~/code/vvorkflow',
      exact: true,
    })
    .focus()
  await page.keyboard.press('ArrowRight')
  const rows = page.getByRole('treeitem', { name: /^README\.md/ })
  await expect(rows).toHaveCount(2)
  const focused = page.locator('.cm-content:focus')
  for (const index of [0, 1]) {
    await rows.nth(index).focus()
    await page.keyboard.press('Meta+ArrowDown')
    await expect(focused).toHaveCount(1)
    await page.keyboard.type('Edit. ')
    await expect(focused).toContainText('Edit. ')
  }
  await expect(
    page.getByRole('tab', { name: 'README.md', exact: true }),
  ).toHaveCount(2)
  await page.getByRole('tab', { name: 'Welcome' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Close others' }).click()
  const dialog = page.getByRole('dialog', {
    name: 'Save the changes to 2 files?',
  })
  await expect(dialog.getByRole('listitem')).toHaveText([
    'README.md',
    'README.md',
  ])
  expect(errors.filter((text) => text.includes('same key'))).toEqual([])
})

test('a save over a file that another program changed asks first', async ({
  page,
}) => {
  const editor = await openScratch(page)
  await editor.press('Control+Home')
  await page.keyboard.type('Mine. ')
  await page.evaluate(() =>
    window.sampleFiles!.change('scratch.md', 'Other.\n'),
  )

  await page.keyboard.press('Meta+S')
  const dialog = page.getByRole('dialog', {
    name: 'scratch.md changed on the disk',
  })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Overwrite' }).click()
  await expect(dialog).toBeHidden()
  await expect(editor).toBeFocused()
  await expect(tab(page)).toHaveAccessibleDescription('')
  expect(await disk(page)).toMatch(/^Mine\. # Job queue/)

  // The other answer drops the edits, and takes the file of the disk.
  await page.keyboard.type('Again. ')
  await page.evaluate(() =>
    window.sampleFiles!.change('scratch.md', 'Theirs.\n'),
  )
  await page.keyboard.press('Meta+S')
  await dialog.getByRole('button', { name: 'Use disk version' }).click()
  await expect(editor).toHaveText('Theirs.')
  await expect(tab(page)).toHaveAccessibleDescription('')
})

test('the question of a conflict stays, with its buttons disabled, until the overwrite ends', async ({
  page,
}) => {
  const editor = await openScratch(page)
  await editor.press('Control+Home')
  await page.keyboard.type('Mine. ')
  await page.evaluate(() =>
    window.sampleFiles!.change('scratch.md', 'Other.\n'),
  )
  await page.keyboard.press('Meta+S')
  const dialog = page.getByRole('dialog', {
    name: 'scratch.md changed on the disk',
  })
  await expect(dialog).toBeVisible()
  // The write of the overwrite waits until the test lets it go.
  await page.evaluate(() => {
    const files = window.sampleFiles!
    const write = files.write
    files.write = (...args) =>
      new Promise((resolve, reject) => {
        window.finishWrite = () => void write(...args).then(resolve, reject)
      })
  })
  await dialog.getByRole('button', { name: 'Overwrite' }).click()
  for (const name of ['Cancel', 'Use disk version', 'Overwrite'])
    await expect(dialog.getByRole('button', { name })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()

  await page.evaluate(() => window.finishWrite!())
  await expect(dialog).toBeHidden()
  await expect(editor).toBeFocused()
  await expect(tab(page)).toHaveAccessibleDescription('')
  expect(await disk(page)).toMatch(/^Mine\. # Job queue/)
})

for (const restored of [false, true]) {
  test(`after an external edit a save checks the version the editor loaded (restored: ${restored})`, async ({
    page,
  }) => {
    const editor = await openScratch(page)
    await editor.press('Control+Home')
    await page.keyboard.type('First. ')
    await page.keyboard.press('Meta+s')
    await expect(tab(page)).toHaveAccessibleDescription('')
    const first = await disk(page)
    await page.evaluate(() =>
      window.sampleFiles!.change('scratch.md', 'External.\n'),
    )
    await expect(editor).toHaveText('External.')
    await editor.press('Control+Home')
    await page.keyboard.type('Second. ')
    if (restored)
      await page.evaluate(
        (first) => window.sampleFiles!.change('scratch.md', first, false),
        first,
      )
    await page.keyboard.press('Meta+s')
    if (restored) {
      await expect(
        page.getByRole('dialog', { name: 'scratch.md changed on the disk' }),
      ).toBeVisible()
      expect(await disk(page)).toBe(first)
    } else {
      await expect(tab(page)).toHaveAccessibleDescription('')
      expect(await disk(page)).toBe('Second. External.\n')
    }
  })
}

for (const choice of ['Use disk version', 'Overwrite']) {
  test(`a failed read after choosing ${choice} keeps the edits and the close guard`, async ({
    page,
  }) => {
    const editor = await openScratch(page)
    await editor.press('Control+Home')
    await page.keyboard.type('Keep. ')
    await page.evaluate(() =>
      window.sampleFiles!.change('scratch.md', 'External.\n', false),
    )
    await page.keyboard.press('Meta+s')
    const dialog = page.getByRole('dialog', {
      name: 'scratch.md changed on the disk',
    })
    await expect(dialog).toBeVisible()
    await page.evaluate(() => {
      window.sampleFiles!.read = () =>
        Promise.reject(new Error('File unavailable'))
    })
    await dialog.getByRole('button', { name: choice }).click()
    await expect(
      page.locator('[data-slot="status-notice"]').getByRole('alert'),
    ).toHaveText('File unavailable')
    await expect(editor).toContainText('Keep.')
    await expect(tab(page)).toHaveAccessibleDescription(
      'Unsaved changes. File unavailable',
    )
    await editor.press('Meta+w')
    await expect(
      page.getByRole('dialog', { name: 'Save the changes to scratch.md?' }),
    ).toBeVisible()
  })
}

test('a change with no word reads again when the tab shows: a clean file takes it, an edited one tells it', async ({
  page,
}) => {
  const editor = await openScratch(page)
  const welcome = page.getByRole('tab', { name: 'Welcome' })

  await page.evaluate(() =>
    window.sampleFiles!.change('scratch.md', 'New.\n', false),
  )
  await welcome.click()
  await tab(page).click()
  await expect(editor).toHaveText('New.')

  await editor.press('Control+End')
  await page.keyboard.type('Edit.')
  await page.evaluate(() =>
    window.sampleFiles!.change('scratch.md', 'Newer.\n', false),
  )
  await welcome.click()
  await tab(page).click()
  const changed = page
    .getByRole('status')
    .filter({ hasText: 'scratch.md changed on the disk' })
  await expect(changed).toBeVisible()
  await expect(editor).toContainText('Edit.')
  await page.getByRole('button', { name: 'Use disk version' }).click()
  await expect(editor).toHaveText('Newer.')
  await expect(changed).toHaveCount(0)
})

test('a change of the disk reads again at once: a clean file takes it, an edited one tells it', async ({
  page,
}) => {
  const editor = await openScratch(page)
  await editor.click()
  await page.evaluate(() => window.sampleFiles!.change('scratch.md', 'New.\n'))
  await expect(editor).toHaveText('New.')
  // The new text does not take the focus away.
  await expect(editor).toBeFocused()

  await editor.press('Control+End')
  await page.keyboard.type('Edit.')
  await page.evaluate(() =>
    window.sampleFiles!.change('scratch.md', 'Newer.\n'),
  )
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: 'scratch.md changed on the disk' }),
  ).toBeVisible()
  // The edit stays, and the text of the disk waits for the user.
  await expect(editor).toContainText('Edit.')
  await expect(editor).not.toContainText('Newer.')
})

test('the menu of a file tab opens its diff with the text of HEAD', async ({
  page,
}) => {
  await page.goto(story)
  const row = page.getByRole('treeitem', { name: /^editor-area\.tsx/ })
  await row.focus()
  await page.keyboard.press('Meta+ArrowDown')
  // Let the new editor take focus before moving it back to the tab.
  await expect(
    page.getByRole('textbox', { name: /editor-area\.tsx$/ }),
  ).toBeFocused()
  const editorTab = fileTab(page, 'editor-area.tsx')
  await editorTab.focus()
  await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: 'Open changes' }).click()

  const diffTab = page.getByRole('tab', { name: 'editor-area.tsx (changes)' })
  await expect(diffTab).toBeVisible()
  await expect(page.locator('.cm-content').last()).toBeFocused()
  // The original at the left has the older retry delay of HEAD.
  await expect(page.locator('.cm-content').first()).toContainText(
    'const RETRY_DELAY_MS = 100',
  )
  await expect(page.locator('.cm-content').last()).toContainText(
    'const RETRY_DELAY_MS = 250',
  )
})

test('the menu of a media tab has no Open changes, which only a text file has', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('treeitem', { name: /^photo\.jpg/ }).focus()
  await page.keyboard.press('Meta+ArrowDown')
  await expect(page.getByRole('img', { name: 'photo.jpg' })).toBeVisible()
  await fileTab(page, 'photo.jpg').focus()
  await page.keyboard.press('Shift+F10')
  const menu = page.getByRole('menu')
  await expect(
    menu.getByRole('menuitem', { name: 'Close', exact: true }),
  ).toBeVisible()
  await expect(
    menu.getByRole('menuitem', { name: 'Open changes' }),
  ).toHaveCount(0)
})

test('Find of the window searches the editable side of a wide diff', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('treeitem', { name: /^editor-area\.tsx/ }).focus()
  await page.keyboard.press('Meta+ArrowDown')
  await expect(
    page.getByRole('textbox', { name: /editor-area\.tsx$/ }),
  ).toBeFocused()
  await fileTab(page, 'editor-area.tsx').focus()
  await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: 'Open changes' }).click()
  const diffTab = page.getByRole('tab', { name: 'editor-area.tsx (changes)' })
  await expect(page.locator('.cm-mergeView')).toBeVisible()

  // The command of the menus, the palette and the shortcut, outside the
  // editor, opens the search where mod+F in the editor opens it.
  await diffTab.focus()
  await page.keyboard.press('Meta+f')
  const sides = page.locator('.cm-mergeViewEditor')
  await expect(
    sides.last().getByRole('textbox', { name: 'Find' }),
  ).toBeFocused()
  await expect(sides.first().locator('.cm-search')).toHaveCount(0)
})

test('a link with a scheme in the preview opens outside the app', async ({
  page,
}) => {
  const editor = await openScratch(page)
  await page.evaluate(() =>
    window.sampleFiles!.change(
      'scratch.md',
      '[Site](https://example.com/a) [Mirror](//example.org/b) [Mail](mailto:team@example.com)\n',
    ),
  )
  await expect(editor).toContainText('[Site]')
  await tab(page).focus()
  await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: 'Open preview' }).click()

  for (const name of ['Site', 'Mirror', 'Mail'])
    await page.getByRole('link', { name }).click()
  // A link with no scheme is a web link.
  expect(await page.evaluate(() => window.openedLinks)).toEqual([
    'https://example.com/a',
    'https://example.org/b',
    'mailto:team@example.com',
  ])
})

test('an image of the preview tells why it is missing, and shows when its file appears', async ({
  page,
}) => {
  const editor = await openScratch(page)
  await page.evaluate(() =>
    window.sampleFiles!.change('scratch.md', '![Chart](./missing/photo.jpg)\n'),
  )
  await expect(editor).toContainText('![Chart]')
  await tab(page).focus()
  await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: 'Open preview' }).click()

  const preview = page.getByRole('region', { name: 'Markdown preview' })
  const missing = preview.getByRole('img', {
    name: 'Chart (Not found: missing/photo.jpg)',
    exact: true,
  })
  const shown = preview.getByRole('img', { name: 'Chart', exact: true })
  const setImage = (present: boolean) =>
    page.evaluate(
      ([worktree, present]) =>
        window.sampleFiles!.setImage(worktree, 'missing/photo.jpg', present),
      [worktree, present] as const,
    )
  await expect(missing).toBeVisible()
  await setImage(true)
  await expect(shown).toBeVisible()
  await setImage(false)
  await expect(missing).toBeVisible()
  await setImage(true)
  await expect(shown).toBeVisible()

  // A program that writes the file in many steps gives one new image after
  // the last step. Until then the last image stays in its place.
  const seen = await preview.evaluate(async (region, worktree) => {
    const states = new Set<string>()
    const look = () => {
      const image = region.querySelector('img')
      const { width, height } = image?.getBoundingClientRect() ?? {}
      states.add(`${image?.getAttribute('src')} ${width}x${height}`)
    }
    const observer = new MutationObserver(look)
    observer.observe(region, {
      subtree: true,
      childList: true,
      attributes: true,
    })
    look()
    for (let write = 0; write < 12; write += 1) {
      window.sampleFiles!.setImage(worktree, 'missing/photo.jpg', true)
      await new Promise((done) => setTimeout(done, 100))
      look()
    }
    const during = states.size
    await new Promise((done) => setTimeout(done, 1000))
    look()
    observer.disconnect()
    return { during, states: [...states] }
  }, worktree)
  expect(seen).toEqual({
    during: 1,
    states: [
      '/media/photo.jpg?revision=2 640x400',
      '/media/photo.jpg?revision=14 640x400',
    ],
  })
})

test('a file that the Explorer opens in the drawer of a narrow window closes the drawer', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 480 })
  await page.goto(story)
  const explorer = page.getByRole('tab', { name: 'Explorer' })
  await expect(explorer).toHaveAttribute('aria-expanded', 'false')
  await explorer.click()
  await page.getByRole('treeitem', { name: /^scratch\.md/ }).focus()
  await page.keyboard.press('Meta+ArrowDown')
  await expect(page.getByRole('tabpanel', { name: 'Explorer' })).toBeHidden()
  await expect(page.getByRole('textbox', { name: 'scratch.md' })).toBeFocused()
})

test('an image and a video of the Explorer open in the media viewer', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('treeitem', { name: /^photo\.jpg/ }).focus()
  await page.keyboard.press('Meta+ArrowDown')
  await expect(page.getByRole('img', { name: 'photo.jpg' })).toBeVisible()
  await expect(page.locator('[data-viewer-focus]:visible')).toBeFocused()

  await page.getByRole('treeitem', { name: /^clip\.webm/ }).focus()
  await page.keyboard.press('Meta+ArrowDown')
  await expect(page.locator('video[src="/media/clip.webm"]')).toBeVisible()
})

test('a preview that shows again takes the focus, as a new preview does', async ({
  page,
}) => {
  const editor = await openScratch(page)
  const preview = page.getByRole('region', { name: 'Markdown preview' })
  const showPreview = async () => {
    await tab(page).focus()
    await page.keyboard.press('Shift+F10')
    await page.getByRole('menuitem', { name: 'Preview to the side' }).click()
  }
  await showPreview()
  await expect(preview).toBeFocused()
  await editor.click()
  await showPreview()
  await expect(preview).toBeFocused()
})

test('the menu of a Markdown tab opens its preview, which shows each save', async ({
  page,
}) => {
  const editor = await openScratch(page)
  await tab(page).focus()
  await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: 'Open preview' }).click()
  const preview = page.getByRole('tab', { name: 'scratch.md (preview)' })
  await expect(preview).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Job queue' })).toBeVisible()

  // A save in the tab of the file reaches the preview.
  await tab(page).click()
  await editor.press('Control+Home')
  await page.keyboard.press('Shift+End')
  await page.keyboard.type('# Task queue')
  await page.keyboard.press('Meta+S')
  await expect(tab(page)).toHaveAccessibleDescription('')
  await preview.click()
  await expect(page.getByRole('heading', { name: 'Task queue' })).toBeVisible()
})

test('renaming a Markdown file updates the title of its in-place preview', async ({
  page,
}) => {
  const editor = await openScratch(page)
  await editor.press('Meta+Shift+v')
  await expect(
    page.getByRole('region', { name: 'Markdown preview' }),
  ).toBeFocused()
  await page.getByRole('treeitem', { name: /^scratch\.md/ }).press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Rename scratch.md' })
  await dialog.getByRole('textbox').fill('notes.md')
  await page.keyboard.press('Enter')
  await expect(dialog).toBeHidden()
  await expect(
    page.getByRole('tab', { name: 'notes.md (preview), preview', exact: true }),
  ).toBeVisible()
  await page.getByRole('treeitem', { name: /^notes\.md/ }).click()
  await expect(fileTab(page, 'notes.md')).toBeVisible()
  expect(await groups(page)).toEqual([['Welcome', 'notes.md, preview']])
})

test('Open preview focuses the in-place preview of the same file across groups', async ({
  page,
}) => {
  const editor = await openScratch(page)
  await editor.press('Meta+Shift+v')
  const preview = page.getByRole('region', { name: 'Markdown preview' })
  await expect(preview).toBeFocused()
  await page.keyboard.press('Meta+Backslash')
  await expect(preview).toHaveCount(2)
  await expect(preview.last()).toBeFocused()
  await expect(
    page.getByRole('tab', { name: 'scratch.md (preview)', exact: true }),
  ).toBeVisible()
  await page.keyboard.press('Meta+Shift+v')
  await expect(editor).toBeFocused()
  await page
    .getByRole('tab', { name: 'scratch.md', exact: true })
    .click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Open preview' }).click()
  await expect(preview).toHaveCount(1)
  await expect(preview).toBeFocused()
  expect(await groups(page)).toEqual([
    ['Welcome', 'scratch.md (preview), preview'],
    ['scratch.md'],
  ])
})

for (const scheme of ['light', 'dark']) {
  test(`Markdown switches in place and keeps the pinned editor in ${scheme}`, async ({
    page,
  }, testInfo) => {
    await page.goto(story + ';colorScheme:' + scheme)
    await page.getByRole('treeitem', { name: /^scratch\.md/ }).click()
    const editor = page.getByRole('textbox', { name: 'scratch.md' })
    await expect(editor).toBeFocused()
    const preview = page.getByRole('region', { name: 'Markdown preview' })
    const toggle = () => page.keyboard.press('Meta+Shift+v')
    const reads = await page.evaluateHandle(() => {
      const files = window.sampleFiles!
      const read = files.read
      let count = 0
      files.read = (...args) => {
        if (args[1] === 'scratch.md') count++
        return read(...args)
      }
      return () => count
    })
    const original = await groups(page)
    expect(original).toEqual([['Welcome', 'scratch.md, preview']])
    await toggle()
    await expect(preview).toBeFocused()
    expect(await groups(page)).toEqual([
      ['Welcome', 'scratch.md (preview), preview'],
    ])
    const rendered = page.getByRole('tab', {
      name: 'scratch.md (preview), preview',
      exact: true,
    })
    await expect(rendered).toHaveAccessibleDescription('Markdown preview')
    await expect(
      preview.getByRole('heading', { name: 'Job queue' }),
    ).toBeVisible()
    await page.mouse.move(0, 0)
    await page.screenshot({
      path: `screens/${testInfo.project.name}/markdown-in-place-${scheme}.png`,
    })
    await expect(
      rendered.getByText('scratch.md (preview)', { exact: true }),
    ).toHaveCSS('font-style', 'italic')
    await toggle()
    await expect(editor).toBeFocused()
    expect(await groups(page)).toEqual(original)
    expect(await reads.evaluate((count) => count())).toBe(0)
    await tab(page).click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Pin tab', exact: true }).click()
    const pinned = page.getByRole('tab', {
      name: 'scratch.md, pinned',
      exact: true,
    })
    await pinned.click()
    await editor.press('Control+End')
    await page.keyboard.insertText(
      '\n' + 'A saved line.\n'.repeat(120) + 'Last line',
    )
    await editor.press('Meta+s')
    await expect(pinned).toHaveAccessibleDescription('')
    await editor.press('Shift+Home')
    const selection = () =>
      page.evaluate(() => document.getSelection()?.toString())
    await expect.poll(selection).toBe('Last line')
    const scroll = () =>
      page.locator('.cm-scroller:visible').evaluate((node) => node.scrollTop)
    await expect.poll(scroll).toBeGreaterThan(0)
    const top = await scroll()
    const before = await groups(page)
    expect(before).toEqual([['scratch.md, pinned', 'Welcome']])
    await toggle()
    await expect(preview).toBeFocused()
    await expect(preview).toContainText('Last line')
    expect(await groups(page)).toEqual([
      ['scratch.md (preview), pinned', 'Welcome'],
    ])
    await toggle()
    await expect(editor).toBeFocused()
    expect(await groups(page)).toEqual(before)
    await expect.poll(selection).toBe('Last line')
    await expect.poll(scroll).toBe(top)
    await editor.press('Meta+z')
    await expect(editor).not.toContainText('Last line')
    await expect(pinned).toHaveAccessibleDescription('Unsaved changes')
  })
}

test('Command+Shift+V toggles a full-width live preview and keeps the draft', async ({
  page,
}) => {
  const editor = await openScratch(page)
  const before = await disk(page)
  await editor.press('Meta+a')
  await page.keyboard.insertText(
    '# Unsaved draft\n\n~~~js\nconst value = 4\n~~~',
  )
  await editor.press('Meta+Shift+v')
  const preview = page.getByRole('region', { name: 'Markdown preview' })
  await expect(
    preview.getByRole('heading', { name: 'Unsaved draft' }),
  ).toBeVisible()
  await expect(preview).toBeFocused()
  expect(await groups(page)).toEqual([
    ['Welcome', 'scratch.md', 'scratch.md (preview)'],
  ])
  await expect(preview.locator('pre code span').first()).toHaveText('const')
  const inset = await preview.evaluate(
    (node) =>
      node.querySelector('h1')!.getBoundingClientRect().left -
      node.getBoundingClientRect().left,
  )
  expect(inset).toBeLessThanOrEqual(17)
  await preview.press('Meta+Shift+v')
  await expect(editor).toBeVisible()
  await expect(preview).toHaveCount(0)
  expect(await groups(page)).toEqual([['Welcome', 'scratch.md']])
  await expect(tab(page)).toHaveAccessibleDescription('Unsaved changes')
  expect(await disk(page)).toBe(before)
  await tab(page).click({ button: 'right' })
  await page
    .getByRole('menuitem', { name: 'Open Markdown preview to the side' })
    .click()
  await expect(editor).toBeVisible()
  await expect(preview).toBeFocused()
  await editor.press('Meta+a')
  await page.keyboard.insertText('# New heading')
  await expect(
    preview.getByRole('heading', { name: 'New heading' }),
  ).toBeVisible()
  expect(await disk(page)).toBe(before)
})

test('a DOT picture stays during an incomplete edit and follows the next valid source', async ({
  page,
}) => {
  const editor = await openScratch(page)
  await tab(page).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Preview to the side' }).click()
  const preview = page.getByRole('region', { name: 'Markdown preview' })
  await expect(preview).toBeFocused()
  const type = async (graph: string) => {
    await editor.press('Meta+a')
    await page.keyboard.insertText(`~~~dot\n${graph}\n~~~`)
  }
  await type('digraph First { a -> b }')
  const image = preview.getByRole('img', { name: 'First' })
  await expect(image).toBeVisible()
  const first = await image.getAttribute('src')
  await type('digraph Second { a -> }')
  await expect(preview.getByRole('alert')).toBeVisible()
  expect(await image.getAttribute('src')).toBe(first)
  await type('digraph Second { a -> b -> c }')
  await expect(preview.getByRole('img', { name: 'Second' })).toBeVisible()
  await expect(preview.getByRole('alert')).toHaveCount(0)
  await expect(editor).toBeFocused()
})

// The preview parses the draft only after a pause in typing, so that a key
// never waits for a parse (docs/conventions/design.md, "Markdown preview and
// media viewer"). The clock of the page is fake, so the test controls the
// pause. The worker answers on its own time, so the test counts the texts
// that the preview sends to it, and waits for the document of the last one.
test('the preview to the side reads the draft after a pause in typing, not on each key', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage as (
      this: Worker,
      ...message: unknown[]
    ) => void
    const counted = window as { parses?: number }
    Worker.prototype.postMessage = function (this: Worker, ...message) {
      counted.parses = (counted.parses ?? 0) + 1
      post.apply(this, message)
    }
  })
  const parses = () =>
    page.evaluate(() => (window as { parses?: number }).parses ?? 0)
  await page.clock.install()
  const editor = await openScratch(page)
  await tab(page).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Preview to the side' }).click()
  const preview = page.getByRole('region', { name: 'Markdown preview' })
  await expect(
    preview.getByRole('heading', { name: 'Job queue' }),
  ).toBeVisible()
  // The menu has closed and the preview has the keyboard, so no move of the
  // focus waits when the clock stops.
  await expect(preview).toBeFocused()
  const parsed = await parses()
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)

  /** Runs the tasks that wait, such as a render of React, but no timer. */
  const settle = () =>
    page.evaluate(async () => {
      for (let round = 0; round < 20; round++)
        await new Promise((done) => {
          const channel = new MessageChannel()
          channel.port1.onmessage = done
          channel.port2.postMessage(undefined)
        })
    })
  await editor.press('Control+Home')
  await page.keyboard.press('Shift+End')
  await page.keyboard.type('# Typed title')
  await expect(editor).toContainText('# Typed title')
  await settle()
  expect(await parses()).toBe(parsed)
  await page.clock.runFor(299)
  await settle()
  expect(await parses()).toBe(parsed)
  await expect(preview).not.toContainText('Typed title')
  await page.clock.runFor(1)
  await expect(
    preview.getByRole('heading', { name: 'Typed title' }),
  ).toBeVisible()
  expect(await parses()).toBe(parsed + 1)
})

test('a shortcut can be changed and reset without stealing Save', async ({
  page,
}) => {
  const editor = await openScratch(page)
  await editor.press('Meta+,')
  await page
    .getByRole('navigation', { name: 'Settings categories' })
    .getByRole('button', { name: 'Hotkeys' })
    .click()
  const shortcut = page.getByRole('textbox', {
    name: 'Hotkey for Toggle Markdown preview',
  })
  await page.getByRole('textbox', { name: 'Search hotkeys' }).fill('markdown')
  await expect(shortcut).toHaveValue('⇧⌘V')
  await shortcut.press('Meta+s')
  await expect(shortcut).toHaveAccessibleDescription(/reserved for/)
  await shortcut.press('Control+Shift+k')
  await expect(shortcut).toHaveAttribute('aria-invalid', 'false')
  await expect(
    page.getByRole('table', { name: 'Hotkeys' }).getByRole('alert'),
  ).toHaveCount(0)
  await expect(shortcut).toHaveValue(/K$/)
  await tab(page).click()
  await editor.press('Meta+Shift+v')
  await expect(
    page.getByRole('region', { name: 'Markdown preview' }),
  ).toHaveCount(0)
  await editor.press('Control+Shift+k')
  const preview = page.getByRole('region', { name: 'Markdown preview' })
  await expect(preview).toBeVisible()
  await preview.press('Meta+,')
  await page
    .getByRole('button', { name: 'Reset hotkey for Toggle Markdown preview' })
    .click()
  await expect(shortcut).toBeFocused()
  await expect(shortcut).toHaveValue('⇧⌘V')
  await page.getByRole('tab', { name: 'scratch.md (preview)' }).click()
  await expect(preview).toBeFocused()
  await preview.press('Meta+Shift+v')
  await expect(editor).toBeFocused()
  await editor.press('Meta+Shift+v')
  await expect(preview).toBeVisible()
})

test('Change language mode opens a searchable palette and Escape keeps the current language', async ({
  page,
}) => {
  const editor = await openScratch(page)
  await editor.press('Meta+Shift+p')
  const command = page.getByRole('combobox', { name: 'Command' })
  await command.fill('change lang')
  await command.press('Enter')
  const mode = page.getByRole('combobox', { name: 'Language mode' })
  await expect(mode).toBeFocused()
  // Base UI can restore focus to the popup a frame after the command
  // input disappears. The next keys must still go to the new combobox.
  await page.getByRole('dialog').focus()
  await page.keyboard.type('no-such-language')
  await expect(mode).toHaveValue('no-such-language')
  await expect(page.getByText('No matching options.')).toBeVisible()
  await mode.press('Enter')
  await expect(mode).toBeFocused()
  await mode.fill('c++')
  await expect(page.getByRole('option').first()).toHaveText('C++')
  await mode.press('Escape')
  await expect(editor).toBeFocused()
  const language = page
    .getByRole('contentinfo')
    .getByRole('button', { name: /Markdown/ })
  await language.click()
  await mode.fill('ts')
  await mode.press('Enter')
  await expect(
    page.getByRole('contentinfo').getByRole('button', { name: /TypeScript/ }),
  ).toBeVisible()
  await expect(editor).toBeFocused()
})

test('file associations and a manual language mode leave the draft intact', async ({
  page,
}) => {
  const editor = await openScratch(page)
  const status = page.getByRole('contentinfo')
  await editor.press('Meta+a')
  await page.keyboard.insertText('const value = 7')
  await status.getByRole('button', { name: /Markdown/ }).click()
  const mode = page.getByRole('combobox', { name: 'Language mode' })
  await expect(mode).toBeFocused()
  await expect(
    page.getByRole('option', { name: 'Automatic (Markdown)' }),
  ).toHaveAttribute('aria-current', 'true')
  await mode.fill('js')
  await expect(page.getByRole('option').first()).toHaveText('JavaScript')
  await mode.press('Enter')
  await expect(editor).toBeFocused()
  await expect(
    editor
      .locator('span')
      .filter({ hasText: /^const$/ })
      .first(),
  ).toBeVisible()
  await editor.press('Meta+,')
  await page
    .getByRole('navigation', { name: 'Settings categories' })
    .getByRole('button', { name: 'Editor' })
    .click()
  await page.getByLabel('File extension').fill('.md')
  await page.getByRole('button', { name: /Associated language/ }).click()
  await page.getByRole('combobox', { name: 'Associated language' }).fill('.rs')
  await page.getByRole('option', { name: 'Rust', exact: true }).click()
  await page.getByRole('button', { name: 'Add association' }).click()
  await tab(page).click()
  await status.getByRole('button', { name: /JavaScript/ }).click()
  await expect(
    page.getByRole('option', { name: 'JavaScript', exact: true }),
  ).toHaveAttribute('aria-current', 'true')
  await page.getByRole('option', { name: 'Automatic (Rust)' }).click()
  await expect(status.getByRole('button', { name: /Rust/ })).toBeVisible()
  await expect(editor).toContainText('const value = 7')
  await expect(tab(page)).toHaveAccessibleDescription('Unsaved changes')
})

test('a PDF preview renders pages, zooms and finds text without an editor', async ({
  page,
}) => {
  await page.goto(story)
  await page
    .getByRole('treeitem', { name: /^report\.pdf/ })
    .press('Meta+ArrowDown')
  const preview = page.getByRole('region', { name: 'Document preview' })
  await expect(preview.locator('canvas')).toHaveAttribute(
    'aria-label',
    'Page 1',
  )
  await expect(preview.getByRole('region', { name: 'Page view' })).toBeFocused()
  await preview.getByRole('button', { name: 'Next page', exact: true }).click()
  await expect(preview.locator('canvas')).toHaveAttribute(
    'aria-label',
    'Page 2',
  )
  const pageNumber = preview.getByRole('spinbutton')
  await pageNumber.fill('')
  await pageNumber.press('Enter')
  await expect(preview.locator('canvas')).toHaveAttribute(
    'aria-label',
    'Page 2',
  )
  await preview.getByRole('button', { name: 'Zoom in' }).click()
  await expect(preview.getByText('125%')).toBeVisible()
  await preview.getByRole('searchbox').fill('field')
  await preview.getByRole('searchbox').press('Enter')
  await expect(preview.locator('mark')).toHaveText('Field')
  await expect(
    preview.getByRole('status').filter({ hasText: 'matching page' }),
  ).not.toContainText('\u00b7')
  await expect(preview.locator('canvas')).toHaveAttribute(
    'aria-label',
    'Page 1',
  )
  await expect(page.locator('.cm-editor')).toHaveCount(0)
})

test('the page keys leave fields and shortcuts alone, scroll, then turn once', async ({
  page,
}) => {
  await page.goto(story)
  await page
    .getByRole('treeitem', { name: /^report\.pdf/ })
    .press('Meta+ArrowDown')
  const reader = page.getByRole('region', { name: 'Document preview' })
  const view = reader.getByRole('region', { name: 'Page view' })
  const at = (page: number) =>
    expect(view.locator('canvas')).toHaveAttribute('aria-label', 'Page ' + page)
  const top = () => view.evaluate((port) => port.scrollTop)
  const bottom = () =>
    view.evaluate(
      (port) => port.scrollHeight - port.scrollTop - port.clientHeight,
    )
  await at(1)
  await view.press('ArrowLeft')
  await view.press('ArrowRight')
  await at(2)
  await view.press('ArrowRight')
  await view.press('ArrowLeft')
  await at(1)
  await view.press('PageDown')
  await expect.poll(top).toBeGreaterThan(0)
  await at(1)
  for (let n = 0; n < 8 && (await bottom()) > 1; n++)
    await view.press('PageDown')
  await expect.poll(bottom).toBeLessThanOrEqual(1)
  await view.press('ArrowDown')
  await at(2)
  await expect.poll(top).toBe(0)
  await view.press('PageUp')
  await at(1)
  await expect.poll(bottom).toBeLessThanOrEqual(1)
  // A delayed scroll from the preceding page must not move the next page.
  await view.press('PageDown')
  await at(2)
  await expect.poll(top).toBe(0)
  await view.press('PageUp')
  await at(1)
  await expect.poll(bottom).toBeLessThanOrEqual(1)
  const search = reader.getByRole('searchbox')
  await search.fill('text')
  await search.press('ArrowRight')
  await search.press('PageDown')
  await reader.getByRole('spinbutton').press('ArrowRight')
  await view.press('Shift+ArrowRight')
  await at(1)
  await reader.getByRole('button', { name: 'Zoom in' }).click()
  await expect
    .poll(() => view.evaluate((port) => port.scrollWidth - port.clientWidth))
    .toBeGreaterThan(1)
  await view.press('ArrowRight')
  await expect
    .poll(() => view.evaluate((port) => port.scrollLeft))
    .toBeGreaterThan(0)
  await at(1)
})

test('two pages share one viewport, follow search and restore the active page', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('treeitem', { name: /^report\.pdf/ }).dblclick()
  const reader = page.getByRole('region', { name: 'Document preview' })
  const view = reader.getByRole('region', { name: 'Page view' })
  const two = reader.getByRole('button', { name: 'Two pages' })
  const canvases = view.locator('canvas')
  await expect(canvases).toHaveCount(1)
  await expect(two).toHaveAttribute('aria-pressed', 'false')
  await two.click()
  await expect(two).toHaveAttribute('aria-pressed', 'true')
  await expect(canvases).toHaveCount(2)
  const first = await canvases.first().boundingBox()
  const second = await canvases.last().boundingBox()
  expect(first!.x + first!.width).toBeLessThan(second!.x)
  expect(first!.y).toBe(second!.y)
  await expect
    .poll(() => view.evaluate((el) => el.scrollHeight - el.clientHeight))
    .toBeLessThanOrEqual(1)
  await expect(
    reader.getByRole('button', { name: 'Next page', exact: true }),
  ).toBeDisabled()
  await reader.getByRole('searchbox').fill('results')
  await reader.getByRole('searchbox').press('Enter')
  await expect(reader.locator('mark')).toHaveText('results')
  await expect(reader.getByRole('spinbutton')).toHaveValue('2')
  await expect(view.locator('[aria-current="page"]')).toHaveAttribute(
    'aria-label',
    'Page 2',
  )
  await page
    .getByRole('treeitem', { name: /^scratch\.md/ })
    .press('Meta+ArrowDown')
  await expect(tab(page)).toBeVisible()
  await page.getByRole('tab', { name: 'report.pdf' }).click()
  await expect(canvases).toHaveCount(2)
  await expect(reader.getByRole('spinbutton')).toHaveValue('2')
  await two.click()
  await expect(canvases).toHaveCount(1)
  await expect(canvases).toHaveAttribute('aria-label', 'Page 2')
})

test('the fields of the PDF reader show the focus as the other fields do', async ({
  page,
}) => {
  await page.goto(story)
  await page
    .getByRole('treeitem', { name: /^report\.pdf/ })
    .press('Meta+ArrowDown')
  const preview = page.getByRole('region', { name: 'Document preview' })
  await expect(preview.locator('canvas')).toHaveAttribute(
    'aria-label',
    'Page 1',
  )
  const focusRing = (field: Locator) =>
    field.evaluate((element: HTMLElement) => {
      element.focus()
      return getComputedStyle(element).boxShadow
    })
  // A field of the Search view, which is the shared input.
  await page.getByRole('tab', { name: 'Search' }).click()
  await page.getByRole('button', { name: 'Filters', exact: true }).click()
  const expected = await focusRing(
    page.getByRole('textbox', { name: 'Files to include' }),
  )
  expect(expected).not.toBe('none')
  for (const field of [
    preview.getByRole('spinbutton', { name: 'Page number' }),
    preview.getByRole('searchbox', { name: 'Find in document' }),
  ])
    expect(await focusRing(field)).toBe(expected)
})

test('invalid input cannot open a file or close the current tab', async ({
  page,
}) => {
  await page.goto(story)
  const row = page.getByRole('treeitem', { name: /^scratch\.md/ })
  await row.focus()
  for (const flags of [
    { repeat: true },
    { isComposing: true },
    { ctrlKey: true },
    { shiftKey: true },
  ]) {
    await row.dispatchEvent('keydown', { key: 'Enter', ...flags })
    await expect(tab(page)).toHaveCount(0)
  }
  await row.press('Meta+ArrowDown')
  await tab(page).focus()
  for (const flags of [
    { repeat: true },
    { isComposing: true },
    { ctrlKey: true },
    { altKey: true },
  ]) {
    await tab(page).dispatchEvent('keydown', {
      key: 'w',
      code: 'KeyW',
      metaKey: true,
      ...flags,
    })
    await expect(tab(page)).toBeVisible()
  }
  await tab(page).press('Meta+w')
  await expect(tab(page)).toHaveCount(0)
})

test('on French AZERTY, the printed Z undoes in the editor and the printed W closes the tab', async ({
  page,
}) => {
  // The keyboard rule (docs/architecture/workbench.md, "Keyboard"): a
  // shortcut follows the letter that the layout prints, not its position.
  await page.goto(story + '&args=platform:windows')
  await page.getByRole('treeitem', { name: /^scratch\.md/ }).press('Enter')
  const editor = page.getByRole('textbox', { name: 'scratch.md' })
  await expect(editor).toBeFocused()
  await editor.press('End')
  await page.keyboard.type(' draft')
  await expect(editor).toContainText('draft')
  // On AZERTY, Z is where US has W, and W is where US has Z.
  const press = (key: string, code: string) =>
    editor.evaluate(
      (element, [key, code]) => {
        element.dispatchEvent(
          new KeyboardEvent('keydown', {
            key,
            code,
            keyCode: key.toUpperCase().charCodeAt(0),
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }),
        )
      },
      [key, code] as const,
    )
  await press('z', 'KeyW')
  await expect(editor).not.toContainText('draft')
  await expect(tab(page)).toBeVisible()
  await expect(editor).toBeFocused()
  await press('w', 'KeyZ')
  await expect(tab(page)).toHaveCount(0)
})

test('the built-in PowerPoint preview reads both slides and turns on the same keys as a PDF', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('treeitem', { name: /^slides\.pptx/ }).dblclick()
  const reader = page.getByRole('region', { name: 'Document preview' })
  const view = reader.getByRole('region', { name: 'Page view' })
  await expect(view.locator('canvas')).toHaveAttribute('aria-label', 'Page 1')
  await expect(view).toBeFocused()
  await expect
    .poll(() => view.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1)
  await view.press('ArrowRight')
  await expect(view.locator('canvas')).toHaveAttribute('aria-label', 'Page 2')
  await reader.getByRole('button', { name: 'Two pages' }).click()
  await expect(view.locator('canvas')).toHaveCount(2)
  const search = reader.getByRole('searchbox')
  await search.fill('Page 1')
  await search.press('Enter')
  await expect(reader.locator('mark')).toHaveText('Page 1')
  await expect(reader.getByRole('spinbutton')).toHaveValue('1')
})

for (const name of ['slides.pptx', 'report.docx']) {
  test(
    'Office search keeps Korean words across font changes and soft wraps in ' +
      name,
    async ({ page }) => {
      await page.goto(story)
      await page
        .getByRole('treeitem')
        .filter({ hasText: name })
        .first()
        .dblclick()
      const reader = page.getByRole('region', { name: 'Document preview' })
      const search = reader.getByRole('searchbox')
      await expect(reader.locator('canvas')).toHaveCount(1)
      for (const term of [
        '1분기',
        '문장이라서',
        ...(name.endsWith('.docx')
          ? ['2행 4열', '서울부산인천제주대전경기']
          : []),
      ]) {
        await search.fill(term)
        await search.press('Enter')
        await expect(reader.locator('mark')).toHaveText(term)
      }
      if (name.endsWith('.docx')) {
        const text = await reader.locator('details p').textContent()
        expect(text).toContain('첫줄\n둘째줄')
        expect(text).toContain('이름\t금액')
        expect(text).toContain('윗줄\n아랫줄')
        expect(text).not.toContain('deleted')
      }
      // Adjacent shapes or table cells are separate source text.
      await search.fill(name.endsWith('.docx') ? '도시합계' : 'Page 11분기')
      await search.press('Enter')
      await expect(reader.getByText('0 matching pages')).toBeVisible()
    },
  )
}

test('Office conversion keeps the sheet and the printed page separate', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('treeitem', { name: /^report\.xlsx/ }).dblclick()
  const sheet = page.getByRole('combobox', { name: 'Sheet' })
  const convert = page.getByRole('button', { name: 'Preview with LibreOffice' })
  const back = page.getByRole('button', { name: 'Use built-in preview' })
  const reader = page.getByRole('region', { name: 'Document preview' })
  const shown = (n: number) =>
    expect(reader.locator('canvas')).toHaveAttribute('aria-label', 'Page ' + n)
  await expect(sheet.locator('option')).toHaveText([
    '서울 지점',
    'More numbers',
  ])
  const search = page.getByRole('searchbox', { name: 'Find in workbook' })
  await search.fill('HIDDEN ONLY')
  await search.press('Enter')
  await expect(page.getByText('No matching cells')).toBeVisible()
  await sheet.selectOption({ label: 'More numbers' })
  await expect(sheet).toHaveValue('2')
  await convert.click()
  await shown(1)
  await reader.getByRole('button', { name: 'Next page', exact: true }).click()
  await shown(2)
  await back.click()
  await expect(sheet).toHaveValue('2')
  await convert.click()
  await shown(2)
})

test('Office conversion leaves focus where the user moved it', async ({
  page,
}) => {
  await page.goto(story)
  const row = page.getByRole('treeitem', { name: /^slides\.pptx/ })
  await row.press('Meta+ArrowDown')
  await page.evaluate(() => {
    const files = window.sampleFiles!
    const convert = files.convertOffice.bind(files)
    const pending = new Promise<void>((resolve) =>
      window.addEventListener('finish-conversion', () => resolve(), {
        once: true,
      }),
    )
    files.convertOffice = async (...args) => {
      await pending
      return convert(...args)
    }
  })
  await page.getByRole('button', { name: 'Preview with LibreOffice' }).click()
  await expect(page.getByText('Opening document…')).toBeVisible()
  await row.focus()
  await page.evaluate(() =>
    window.dispatchEvent(new Event('finish-conversion')),
  )
  await expect(page.getByRole('region', { name: 'Page view' })).toBeVisible()
  await expect(row).toBeFocused()
})

test('Office conversion requires an explicit request and keeps the view across tab changes', async ({
  page,
}) => {
  await page.goto(story)
  // A double-click keeps the tab open, so that the next file has its own tab.
  await page.getByRole('treeitem', { name: /^slides\.pptx/ }).dblclick()
  const request = page.getByRole('button', { name: 'Preview with LibreOffice' })
  await expect(request).toBeVisible()
  await expect(page.locator('canvas')).toHaveCount(1)
  await request.click()
  await expect(
    page.getByRole('button', { name: 'Use built-in preview' }),
  ).toBeVisible()
  const preview = page.getByRole('region', { name: 'Document preview' })
  await expect(preview.getByRole('region', { name: 'Page view' })).toBeFocused()
  await preview.getByRole('button', { name: 'Next page', exact: true }).click()
  await preview.getByRole('button', { name: 'Zoom in' }).click()
  await expect(preview.locator('canvas')).toHaveAttribute(
    'aria-label',
    'Page 2',
  )
  await page
    .getByRole('treeitem', { name: /^scratch\.md/ })
    .press('Meta+ArrowDown')
  await expect(tab(page)).toBeVisible()
  await page.getByRole('tab', { name: 'slides.pptx' }).click()
  await expect(preview.locator('canvas')).toHaveAttribute(
    'aria-label',
    'Page 2',
  )
  await expect(preview.getByText('125%')).toBeVisible()
  await page.evaluate(() =>
    window.sampleFiles!.change('slides.pptx', 'updated'),
  )
  await expect(request).toBeVisible()
  await expect(preview.locator('canvas')).toHaveAttribute(
    'aria-label',
    'Page 2',
  )
  await expect(preview.getByText('Page 2', { exact: true })).toBeAttached()
  await request.click()
  await expect(preview.locator('canvas')).toHaveAttribute(
    'aria-label',
    'Page 2',
  )
})

for (const [platform, mod] of [
  ['macos', 'Meta'],
  ['linux', 'Control'],
] as const)
  test(
    'Quick Open finds files and leaves the command palette separate on ' +
      platform,
    async ({ page }) => {
      await page.goto(story + '&args=platform:' + platform)
      await page.getByRole('treeitem', { name: /^scratch\.md/ }).focus()
      await page.keyboard.press(mod + '+p')
      const input = page.getByRole('combobox', { name: 'File name or path' })
      await input.fill('sctmd')
      await expect(
        page.getByRole('option', { name: /scratch\.md/ }),
      ).toBeVisible()
      await input.press('Enter')
      await expect(
        page.getByRole('textbox', { name: 'scratch.md' }),
      ).toBeFocused()
      await page.keyboard.press(mod + '+Shift+p')
      await expect(
        page.getByRole('combobox', { name: 'Command' }),
      ).toBeFocused()
    },
  )

// The engine ranks the files of all the worktrees in one answer, so each
// worktree has its files in the list (docs/architecture/tools.md, "Search").
test('Quick Open lists the files of each worktree of the workspace', async ({
  page,
}) => {
  await page.goto(story + '&args=platform:linux')
  await page.getByRole('treeitem', { name: /^scratch\.md/ }).focus()
  await page.keyboard.press('Control+p')
  await page.getByRole('combobox', { name: 'File name or path' }).fill('readme')
  const readmes = page.getByRole('option', { name: /^README\.md/ })
  await expect(readmes).toHaveCount(2)
  await expect(
    readmes.filter({ hasText: 'vvorkflow.terminal-tabs' }),
  ).toHaveCount(1)
  await expect(readmes.filter({ hasText: /code\/vvorkflow$/ })).toHaveCount(1)
})

test('Go to line and Go back restore the editor cursor', async ({ page }) => {
  const editor = await openScratch(page)
  await editor.press('Control+g')
  const line = page.locator('.cm-goto-line input[name=line]')
  await line.fill('10')
  await line.press('Enter')
  const current = page.locator('.cm-lineNumbers .cm-activeLineGutter')
  await expect(current).toHaveText('10')
  await editor.press('Control+Minus')
  await expect(current).toHaveText('1')
  await expect(editor).toBeFocused()
})

test('Go back crosses file tabs without saving the draft', async ({ page }) => {
  const editor = await openScratch(page)
  await editor.press('ArrowDown')
  await page.keyboard.insertText('draft text')
  await page
    .getByRole('treeitem', { name: /^README\.md/ })
    .first()
    .press('Meta+ArrowDown')
  const readme = page.getByRole('textbox', { name: 'README.md' })
  await expect(readme).toBeFocused()
  await readme.press('Control+Minus')
  await expect(editor).toBeFocused()
  await expect(editor).toContainText('draft text')
  await expect(
    page.locator('.cm-lineNumbers:visible .cm-activeLineGutter'),
  ).toHaveText('2')
  expect(await disk(page)).not.toContain('draft text')
})

test('Go back from a media tab returns to the last place in a text editor', async ({
  page,
}) => {
  const editor = await openScratch(page)
  await editor.press('Control+g')
  const line = page.locator('.cm-goto-line input[name=line]')
  await line.fill('3')
  await line.press('Enter')
  await page.getByRole('treeitem', { name: /^photo\.jpg/ }).focus()
  await page.keyboard.press('Meta+ArrowDown')
  const viewer = page.locator('[data-viewer-focus]:visible')
  await expect(viewer).toBeFocused()
  // The page stays busy after the editor gets the focus, as on a loaded
  // computer, so the browser reports its caret at the start of the text late.
  await page.evaluate(() => {
    const busy = ({ target }: FocusEvent) => {
      if (!(target instanceof Element && target.matches('.cm-content'))) return
      document.removeEventListener('focusin', busy)
      const end = performance.now() + 300
      while (performance.now() < end);
    }
    document.addEventListener('focusin', busy)
  })
  await viewer.press('Control+Minus')
  await expect(editor).toBeFocused()
  await expect(
    page.locator('.cm-lineNumbers:visible .cm-activeLineGutter'),
  ).toHaveText('3')
})

test('a move leaves an unsaved file and its draft in place', async ({
  page,
}) => {
  const editor = await openScratch(page)
  await editor.press('x')
  const file = page.getByRole('treeitem', { name: /^scratch\.md/ })
  await file.dragTo(page.getByRole('treeitem', { name: /^desktop\b/ }))
  // The move runs with no question, and its refusal shows.
  const dialog = page.getByRole('dialog', {
    name: 'Could not transfer the items',
  })
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(editor).toContainText('x# Job queue')
  await expect(file).toHaveAttribute('aria-level', '3')
})

// The notices of a file tab are in the status bar while the tab shows
// (docs/conventions/design.md, "Shell", item 8).
const notice = (page: Page) => page.locator('[data-slot="status-notice"]')
const changedOnDisk =
  'scratch.md changed on the disk. A save asks before it overwrites it.'
/** The editor area and the file editor, which a notice never moves. */
const layout = (page: Page) =>
  Promise.all(
    [
      page.getByRole('main', { name: 'Editor' }),
      page.locator('.cm-editor').filter({ visible: true }),
    ].map((region) => region.boundingBox()),
  )

test('a change on the disk shows in the status bar for its tab, waits on the tab, and never moves the editor', async ({
  page,
}) => {
  const editor = await openScratch(page)
  const before = await layout(page)
  await editor.press('Control+End')
  await page.keyboard.type('Edit.')
  await page.evaluate(() =>
    window.sampleFiles!.change('scratch.md', 'Newer.\n'),
  )
  await expect(notice(page).getByRole('status')).toHaveText(changedOnDisk)
  const use = notice(page).getByRole('button', { name: 'Use disk version' })
  await expect(use).toBeVisible()
  expect(await layout(page)).toEqual(before)

  // Another tab shows its own notices: none here. The change waits on its tab.
  await page.getByRole('tab', { name: 'Welcome' }).click()
  await expect(notice(page).getByRole('button')).toHaveCount(0)
  await expect(notice(page).getByRole('status')).toHaveText('')
  await expect(tab(page)).toHaveAccessibleDescription(
    `Unsaved changes. ${changedOnDisk}`,
  )
  // A hidden tab keeps its information in the list without an error count.
  await page.getByRole('button', { name: 'Notifications', exact: true }).click()
  const recent = page.getByRole('list', { name: 'Recent notices' })
  await expect(recent.getByRole('listitem')).toContainText('Files')
  await expect(recent).toContainText(changedOnDisk)
  await page.keyboard.press('Escape')
  await expect(recent).toBeHidden()
  await tab(page).click()
  await expect(notice(page).getByRole('status')).toHaveText(changedOnDisk)
  expect(await layout(page)).toEqual(before)

  // The keyboard takes the disk text, as one step of the undo history.
  await notice(page).getByRole('button', { name: changedOnDisk }).focus()
  await tabToControl(page)
  await expect(use).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(editor).toHaveText('Newer.')
  await expect(notice(page).getByRole('button')).toHaveCount(0)
  await expect(tab(page)).not.toHaveAttribute('aria-description')
  await editor.press('Meta+z')
  await expect(editor).toContainText('Edit.')
  expect(await layout(page)).toEqual(before)
})

test('a failed save shows in the status bar before a change on the disk, and never moves the editor', async ({
  page,
}) => {
  const editor = await openScratch(page)
  const before = await layout(page)
  await editor.press('Control+End')
  await page.keyboard.type('Edit.')
  await page.evaluate(() => {
    window.sampleFiles!.write = () => Promise.reject(new Error('Disk full'))
  })
  await editor.press('Meta+s')
  await expect(notice(page).getByRole('alert')).toHaveText('Disk full')
  expect(await layout(page)).toEqual(before)
  // A notice that can lose edits comes first.
  await page.evaluate(() =>
    window.sampleFiles!.change('scratch.md', 'Newer.\n'),
  )
  await expect(tab(page)).toHaveAccessibleDescription(
    'Unsaved changes. Disk full',
  )
  await expect(notice(page).getByRole('alert')).toHaveText('Disk full')
  await expect(notice(page).getByRole('status')).toHaveText('')
  await notice(page).getByRole('button', { name: 'Disk full' }).click()
  const entries = page
    .getByRole('list', { name: 'Recent notices' })
    .getByRole('listitem')
  await expect(entries).toContainText([changedOnDisk, 'Disk full'])
  await expect(entries.last()).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(notice(page).getByRole('alert')).toHaveText('Disk full')
  expect(await layout(page)).toEqual(before)
})

test('in a narrow window a change on the disk shows its action and never moves the editor', async ({
  page,
}) => {
  const editor = await openScratch(page)
  await page.setViewportSize({ width: 320, height: 480 })
  await editor.click()
  await editor.press('Control+End')
  const before = await layout(page)
  await page.keyboard.type('Edit.')
  await page.evaluate(() =>
    window.sampleFiles!.change('scratch.md', 'Newer.\n'),
  )
  const use = notice(page).getByRole('button', { name: 'Use disk version' })
  await expect(use).toBeVisible()
  const box = (await use.boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(320)
  expect(box.height).toBeGreaterThanOrEqual(24)
  expect(await layout(page)).toEqual(before)
})
