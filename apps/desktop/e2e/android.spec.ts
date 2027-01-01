import { expect, test, type Page } from '@playwright/test'

declare global {
  interface Window {
    /** The link to the sample PC (`fixtures/android.ts`). */
    phoneLink?: {
      close: () => void
      unreachable: number
      refused: boolean
      edit: (text: string) => void
      projects: (paths: string[]) => void
      started: string[]
      resizes: { columns: number; rows: number }[]
      inputs: string[]
      attachments: number
      failWatch: boolean
      legacy: boolean
      openedLinks: string[]
      copies: string[]
      copyCancelled: boolean
      state?: unknown
      searches: string[]
      watches: string[]
      hold: boolean
      answer: () => void
      textSearches: string[]
      holdMore: boolean
      more: () => void
      cancels: number[]
      statusHeld: string[]
      reply: (worktree: string) => void
      back: () => void
      backListeners: () => number
      requests: string[]
      checks: number
      failCheck: boolean
      publish: (answer: string | null) => void
      opened: (string | null)[]
      refusal?: string
    }
  }
}

// The PCs of the Android app (docs/architecture/android.md, "Drafts").
const story =
  '/iframe.html?id=screens-android--computers&viewMode=story&globals=a11y.manual:!true'

test.describe('Android Settings', () => {
  test.use({ viewport: { width: 320, height: 640 } })
  const button = (page: Page, name: string) =>
    page.getByRole('button', { name, exact: true })
  const settings = (page: Page) => page.getByRole('main', { name: 'Settings' })
  const size = (page: Page, label: string) =>
    page.getByRole('group', { name: label, exact: true })
  const back = (page: Page) => page.evaluate(() => window.phoneLink!.back())
  const requests = (page: Page) =>
    page.evaluate(() => window.phoneLink!.requests)
  const listeners = (page: Page) =>
    page.evaluate(() => window.phoneLink!.backListeners())
  const update = (page: Page) =>
    page.getByRole('switch', { name: 'Automatic update checks' })
  const wrap = (page: Page) =>
    page.getByRole('switch', { name: 'Editor word wrap' })

  test('one Back handler covers the root and its layers and returns focus to Settings', async ({
    page,
  }) => {
    await page.goto(story)
    await expect(page.getByText('Your PCs')).toBeVisible()
    const entry = button(page, 'Settings')
    const before = await requests(page)
    expect(await listeners(page)).toBe(0)
    await entry.click()
    await expect(settings(page)).toBeVisible()
    await expect(page.getByText('Your PCs')).toBeHidden()
    await expect.poll(() => listeners(page)).toBe(1)
    await back(page)
    await expect(entry).toBeFocused()
    await expect.poll(() => listeners(page)).toBe(0)
    await entry.click()
    await page.keyboard.press('Escape')
    await expect(entry).toBeFocused()
    await expect(button(page, 'Third-party licenses')).toHaveCount(0)
    expect(await requests(page)).toEqual(before)
    await button(page, 'Forget Studio Mac').click()
    const question = page.getByText(/3 unsaved drafts/)
    await expect(question).toBeVisible()
    await entry.click()
    await expect(settings(page)).toBeVisible()
    expect(await listeners(page)).toBe(1)
    await back(page)
    await expect(entry).toBeFocused()
    await expect(question).toBeVisible()
    await back(page)
    await expect(question).toBeHidden()
  })

  test('the controls fit 320 px, honor the size limits and keep their places across changes', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem('vvorkflow.terminal.zoom', '34')
      localStorage.setItem('vvorkflow.text.zoom', '-7')
    })
    await page.goto(story)
    await button(page, 'Settings').click()
    const view = settings(page)
    const places = () =>
      view.locator('button, input[type="radio"]').evaluateAll((controls) =>
        controls.map((control) => {
          const rect = control.getBoundingClientRect()
          return [
            rect.x,
            (control as HTMLElement).offsetTop,
            rect.width,
            rect.height,
          ]
        }),
      )
    const before = await places()
    expect(before.length).toBeGreaterThanOrEqual(15)
    for (const [x, , width, height] of before) {
      expect(width).toBeGreaterThanOrEqual(48)
      expect(height).toBeGreaterThanOrEqual(48)
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x + width).toBeLessThanOrEqual(320)
    }
    const terminal = size(page, 'Terminal text size')
    const file = size(page, 'File text size')
    await terminal.getByRole('button', { name: 'Increase' }).click()
    await expect(
      terminal.getByRole('button', { name: 'Increase' }),
    ).toBeDisabled()
    await file.getByRole('button', { name: 'Decrease' }).click()
    await expect(file.getByRole('button', { name: 'Decrease' })).toBeDisabled()
    await expect(terminal).toContainText('48px')
    await expect(file).toContainText('8px')
    await terminal.getByRole('button', { name: /Reset size/ }).click()
    await file.getByRole('button', { name: /Reset size/ }).click()
    await expect(terminal).toContainText('13px')
    await expect(file).toContainText('16px')
    await page.getByRole('radio', { name: 'System' }).focus()
    await page.keyboard.press('ArrowRight')
    await expect(page.getByRole('radio', { name: 'Light' })).toBeChecked()
    await wrap(page).click()
    await button(page, 'Check now').click()
    await expect(page.getByText('Checking for updates…')).toBeVisible()
    await page.evaluate(() => window.phoneLink!.publish('v0.21.0'))
    await expect(page.getByText('vvorkflow 0.21.0 is available.')).toBeVisible()
    expect(await places()).toEqual(before)
    expect(await view.evaluate((view) => view.scrollWidth)).toBe(320)
    expect(
      await page.evaluate(() => document.documentElement.scrollHeight),
    ).toBe(640)
  })

  test('manual checks retry and open the release even after dismissal and with automatic checks off', async ({
    page,
  }) => {
    await page.goto(story)
    await expect(page.getByText('Your PCs')).toBeVisible()
    await page.evaluate(() => window.phoneLink!.publish('v0.21.0'))
    await button(page, 'Dismiss notice').click()
    await button(page, 'Settings').click()
    await update(page).click()
    await expect(update(page)).not.toBeChecked()
    await page.evaluate(() => {
      window.phoneLink!.failCheck = true
    })
    await button(page, 'Check now').click()
    await expect(page.getByText('Could not check for updates.')).toBeVisible()
    await page.evaluate(() => {
      window.phoneLink!.failCheck = false
    })
    await button(page, 'Check now').click()
    await expect(page.getByText('vvorkflow 0.21.0 is available.')).toBeVisible()
    await button(page, 'Open release').click()
    expect(await page.evaluate(() => window.phoneLink!.opened)).toEqual([
      'v0.21.0',
    ])
    expect(await page.evaluate(() => window.phoneLink!.checks)).toBe(3)
    await button(page, 'Back').click()
    await expect(page.getByText('Update available')).toBeHidden()
    await page.reload()
    const pc = page.getByRole('button', { name: /^Studio Mac / })
    await expect(pc).toBeVisible()
    expect(await page.evaluate(() => window.phoneLink!.checks)).toBe(0)
    for (const [version, title] of [
      [21, 'Update this app'],
      [19, 'Update the PC'],
    ] as const) {
      await page.evaluate((engine) => {
        window.phoneLink!.refusal = `The protocols differ: client 20, engine ${engine}. Update the older one.`
      }, version)
      await pc.click()
      await page.getByText(title, { exact: true }).click()
    }
    expect(await page.evaluate(() => window.phoneLink!.opened)).toEqual([
      null,
      null,
    ])
    expect(await page.evaluate(() => window.phoneLink!.checks)).toBe(0)
    await button(page, 'Settings').click()
    await update(page).click()
    await expect
      .poll(() => page.evaluate(() => window.phoneLink!.checks))
      .toBe(1)
    await page.evaluate(() => window.phoneLink!.publish(null))
    await button(page, 'Check now').click()
    await expect(page.getByText('This app is up to date.')).toBeVisible()
  })

  test('PC and workspace entry share settings without requests, losing a connection or clearing a draft', async ({
    page,
  }) => {
    await page.goto(story)
    const entry = button(page, 'Settings')
    const pc = page.getByRole('button', { name: /^Studio Mac / })
    await expect(pc).toBeVisible()
    const before = await requests(page)
    await entry.click()
    await page.getByRole('radio', { name: 'Dark' }).check()
    await size(page, 'Terminal text size')
      .getByRole('button', { name: 'Decrease' })
      .click()
    await size(page, 'File text size')
      .getByRole('button', { name: 'Increase' })
      .click()
    await wrap(page).click()
    await update(page).click()
    await button(page, 'Back').click()
    await expect(entry).toBeFocused()
    expect(await requests(page)).toEqual(before)

    await page.reload()
    await pc.click()
    const workspace = page.getByRole('button', { name: /^atlas-api/ }).first()
    await expect(workspace).toBeVisible()
    const connected = await requests(page)
    await entry.click()
    await expect(page.getByRole('radio', { name: 'Dark' })).toBeChecked()
    await expect(size(page, 'Terminal text size')).toContainText('12px')
    await expect(size(page, 'File text size')).toContainText('17px')
    await expect(wrap(page)).not.toBeChecked()
    await expect(update(page)).not.toBeChecked()
    expect(await listeners(page)).toBe(1)
    await back(page)
    await expect(entry).toBeFocused()
    await expect(workspace).toBeVisible()
    expect(await requests(page)).toEqual(connected)

    await workspace.click()
    await page.getByText('README.md', { exact: true }).click()
    const editor = page.getByRole('textbox', { name: 'README.md' })
    await expect(editor).toHaveCSS('font-size', '17px')
    await expect(editor).not.toHaveClass(/cm-lineWrapping/)
    await editor.focus()
    await page.keyboard.insertText('kept draft ')
    await button(page, 'More options').click()
    await button(page, 'Text size').click()
    await button(page, 'Zoom in').click()
    await expect(editor).toHaveCSS('font-size', '18px')
    await button(page, 'Back').click()
    await button(page, 'Back').click()
    await expect(workspace).toBeVisible()
    const draft = await page.evaluate(() => window.phoneLink!.state)
    expect(JSON.stringify(draft)).toContain('kept draft')
    const afterEdit = await requests(page)
    await entry.click()
    await expect(size(page, 'File text size')).toContainText('18px')
    await button(page, 'Reset settings').click()
    await button(page, 'Cancel').click()
    await expect(size(page, 'File text size')).toContainText('18px')
    await button(page, 'Reset settings').click()
    await button(page, 'Reset').click()
    await expect(button(page, 'Reset settings')).toBeFocused()
    await expect(page.getByRole('radio', { name: 'System' })).toBeChecked()
    await expect(size(page, 'Terminal text size')).toContainText('13px')
    await expect(size(page, 'File text size')).toContainText('16px')
    await expect(wrap(page)).toBeChecked()
    await expect(update(page)).toBeChecked()
    expect(
      await page.evaluate(() =>
        [
          'vvorkflow.android.settings',
          'vvorkflow.terminal.zoom',
          'vvorkflow.text.zoom',
        ].map((key) => localStorage.getItem(key)),
      ),
    ).toEqual([null, null, null])
    await page.keyboard.press('Escape')
    await expect(entry).toBeFocused()
    expect(await requests(page)).toEqual(afterEdit)
    expect(await page.evaluate(() => window.phoneLink!.state)).toEqual(draft)

    await workspace.click()
    await page.getByRole('button', { name: /^README\.md.*atlas-api/ }).click()
    await expect(editor).toContainText('kept draft')
    await expect(editor).toHaveCSS('font-size', '16px')
    await expect(editor).toHaveClass(/cm-lineWrapping/)
    await button(page, 'Back').click()
    await button(page, 'Back').click()
    await button(page, 'Disconnect').click()
    await expect(pc).toBeVisible()
  })
})

test('forgetting a PC says how many unsaved drafts go with it, and Cancel keeps both', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(story)
  const studio = page.getByRole('button', { name: 'Forget Studio Mac' })
  await studio.click()
  const warning =
    'This also deletes 3 unsaved drafts that this device keeps for this PC.'
  await expect(page.getByText(warning)).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByText(warning)).toHaveCount(0)
  await expect(page.getByText('Studio Mac')).toBeVisible()

  await studio.click()
  await expect(page.getByText(warning)).toBeVisible()
  await page.getByRole('button', { name: 'Forget PC' }).click()
  await expect(page.getByText('Studio Mac')).toHaveCount(0)

  // A PC without drafts keeps the question as it was.
  await page.getByRole('button', { name: 'Forget Windows desktop' }).click()
  await expect(
    page.getByRole('heading', { name: 'Forget Windows desktop?' }),
  ).toBeVisible()
  await expect(page.getByText(/unsaved draft/)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Forget PC' })).toBeEnabled()
})

// The update notice (docs/architecture/android.md, "Update notice").
test('the update notice takes its row below the PCs, opens its release and stays dismissed for its version', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto(story)
  const studio = page.getByRole('button', { name: /^Studio Mac / })
  const top = async () => (await studio.boundingBox())?.y
  await expect(studio).toBeVisible()
  const before = await top()
  const notice = page.getByRole('button', {
    name: 'Update available vvorkflow 0.20.0',
  })
  await page.evaluate(() => window.phoneLink!.publish('v0.20.0'))
  await expect(notice).toBeVisible()
  expect(await top()).toBe(before)
  await notice.click()
  expect(await page.evaluate(() => window.phoneLink!.opened)).toEqual([
    'v0.20.0',
  ])

  await page.getByRole('button', { name: 'Dismiss notice' }).click()
  await expect(notice).toHaveCount(0)
  expect(await top()).toBe(before)
  expect(
    await page.evaluate(() =>
      localStorage.getItem('vvorkflow.update-notice.dismissed'),
    ),
  ).toBe('release v0.20.0')
  // The next release shows again after a start of the app.
  await page.reload()
  await expect(studio).toBeVisible()
  await page.evaluate(() => window.phoneLink!.publish('v0.21.0'))
  await expect(
    page.getByRole('button', { name: 'Update available vvorkflow 0.21.0' }),
  ).toBeVisible()
  expect(await top()).toBe(before)

  // The row keeps its height without a notice, so the centered pairing form
  // stays in place too.
  await page.goto(story.replace('--computers', '--pair'))
  const heading = page.getByRole('heading', { name: 'Connect to a PC' })
  await expect(heading).toBeVisible()
  const form = (await heading.boundingBox())?.y
  await page.evaluate(() => window.phoneLink!.publish('v0.22.0'))
  await expect(
    page.getByRole('button', { name: 'Update available vvorkflow 0.22.0' }),
  ).toBeVisible()
  expect((await heading.boundingBox())?.y).toBe(form)
})

test('Settings ends with the version and licenses and Back returns focus one layer at a time', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto(story)
  const studio = page.getByRole('button', { name: /^Studio Mac / })
  await expect(studio).toBeVisible()
  const before = (await studio.boundingBox())?.y
  const entry = page.getByRole('button', { name: 'Settings', exact: true })
  const version = page.getByText('vvorkflow 0.19.0', { exact: true })
  const open = page.getByRole('button', { name: 'Third-party licenses' })
  await expect(open).toHaveCount(0)
  await expect(version).toHaveCount(0)
  await entry.click()
  const settings = page.getByRole('main', { name: 'Settings' })
  await expect(version).toBeVisible()
  await expect(settings.getByRole('button').last()).toHaveText(
    'Third-party licenses',
  )
  const box = (await open.boundingBox())!
  expect(box.height).toBeGreaterThanOrEqual(48)
  expect(box.x + box.width).toBeLessThanOrEqual(320)

  await open.click()
  const sheet = page.getByRole('dialog', { name: 'Third-party licenses' })
  await expect(
    sheet.getByRole('region', { name: 'License texts' }),
  ).toContainText('Third-party software in vvorkflow')
  await expect
    .poll(() => sheet.boundingBox())
    .toEqual({ x: 0, y: 0, width: 320, height: 640 })
  await page.evaluate(() => window.phoneLink!.back())
  await expect(sheet).toBeHidden()
  await expect(open).toBeFocused()
  await page.evaluate(() => window.phoneLink!.back())
  await expect(entry).toBeFocused()
  expect((await studio.boundingBox())?.y).toBe(before)
})

test('the version and licenses fit above the bottom inset with large text', async ({
  page,
}) => {
  // Android gives the whole WebView, including portals, the space above the bar.
  const bottomInset = 48
  const height = 640 - bottomInset
  await page.setViewportSize({ width: 320, height })
  await page.goto(story)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const version = page.getByText('vvorkflow 0.19.0', { exact: true })
  const open = page.getByRole('button', { name: 'Third-party licenses' })
  await expect(version).toBeVisible()
  await page.evaluate(() => {
    const root = document.documentElement
    for (const token of ['--vv-text-sm', '--vv-leading-sm']) {
      const size = getComputedStyle(root).getPropertyValue(token)
      root.style.setProperty(token, `calc(${size} * 1.3)`)
    }
  })
  await open.scrollIntoViewIfNeeded()
  for (const item of [version, open]) {
    await expect(item).toBeInViewport({ ratio: 1 })
    expect(await item.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    )
  }
  expect((await open.boundingBox())!.height).toBeGreaterThanOrEqual(48)
  await open.click()
  const sheet = page.getByRole('dialog', { name: 'Third-party licenses' })
  await expect
    .poll(() => sheet.boundingBox())
    .toEqual({ x: 0, y: 0, width: 320, height })
  const close = sheet.getByRole('button', { name: 'Close' })
  await expect(close).toBeInViewport({ ratio: 1 })
  await close.click()
  await expect(sheet).toBeHidden()
  await expect(open).toBeFocused()
})

test('licenses open from Workspaces without leaving the PC and Escape closes only the top layer', async ({
  page,
}) => {
  await page.goto(story)
  await page.getByRole('button', { name: /^Studio Mac / }).click()
  const workspace = page.getByRole('button', { name: /^atlas-api/ }).first()
  await expect(workspace).toBeVisible()
  const before = await page.evaluate(() => window.phoneLink!.requests)
  const entry = page.getByRole('button', { name: 'Settings', exact: true })
  await entry.click()
  const licenses = page.getByRole('button', { name: 'Third-party licenses' })
  await licenses.click()
  const sheet = page.getByRole('dialog', { name: 'Third-party licenses' })
  await expect(sheet).toBeVisible()
  expect(await page.evaluate(() => window.phoneLink!.backListeners())).toBe(1)
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(licenses).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(entry).toBeFocused()
  await expect(workspace).toBeVisible()
  expect(await page.evaluate(() => window.phoneLink!.requests)).toEqual(before)
})

test('a PC of another protocol tells which side to update, and the notice opens the releases', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(story)
  const studio = page.getByRole('button', { name: /^Studio Mac / })
  await expect(studio).toBeVisible()
  await page.evaluate(() => {
    window.phoneLink!.publish(null)
    window.phoneLink!.refusal =
      'The protocols differ: client 18, engine 19. Update the older one.'
  })
  await studio.click()
  await expect(page.getByRole('alert')).toContainText('client 18, engine 19')
  const phone = page.getByRole('button', {
    name: 'Update this app The PC is newer.',
  })
  await phone.click()
  expect(await page.evaluate(() => window.phoneLink!.opened)).toEqual([null])

  await page.evaluate(() => {
    window.phoneLink!.refusal =
      'The protocols differ: client 18, engine 17. Update the older one.'
  })
  await page.getByRole('button', { name: /^Windows desktop / }).click()
  await expect(
    page.getByRole('button', { name: 'Update the PC This app is newer.' }),
  ).toBeVisible()
  await expect(phone).toHaveCount(0)
})

// After the end of the connection, one recovery probes the PC until it
// answers (docs/architecture/android.md, "Terminals and recovery").
const editor =
  '/iframe.html?id=screens-android--editor&viewMode=story&globals=a11y.manual:!true'

test('while the PC cannot be reached only Reconnecting shows, and the page comes back by itself', async ({
  page,
}) => {
  await page.clock.install()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(editor)
  const text = page.getByRole('textbox', { name: 'job-queue.ts' })
  await expect(text).toBeVisible()

  await page.evaluate(() => {
    window.phoneLink!.unreachable = Infinity
    window.phoneLink!.close()
  })
  await expect(page.getByText('Reconnecting…')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)

  // The PC answers the next probe, which comes after the longest wait.
  await page.evaluate(() => {
    window.phoneLink!.unreachable = 0
  })
  await page.clock.runFor(10_000)
  await expect(page.getByText('Reconnecting…')).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await text.click()
  await page.keyboard.type('x')
  await expect(page.getByRole('button', { name: 'Save' })).toBeEnabled()
})

test('a probe that the PC refuses shows its failure, and Retry opens the connection again', async ({
  page,
}) => {
  await page.clock.install()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(editor)
  await expect(
    page.getByRole('textbox', { name: 'job-queue.ts' }),
  ).toBeVisible()

  const surface = page.locator('.cm-editor')
  const top = (await surface.boundingBox())!.y
  await page.evaluate(() => {
    window.phoneLink!.refused = true
    window.phoneLink!.close()
  })
  const failure = page.getByRole('alert')
  await expect(failure).toContainText('Access denied.')
  expect((await surface.boundingBox())!.y).toBe(top)
  await expect(page.getByText('Reconnecting…')).toHaveCount(0)

  // A probe that cannot reach the PC ends the failure: only Reconnecting shows.
  await page.evaluate(() => {
    window.phoneLink!.unreachable = Infinity
  })
  await failure.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByText('Reconnecting…')).toBeVisible()
  await expect(failure).toHaveCount(0)
  expect((await surface.boundingBox())!.y).toBe(top)

  await page.evaluate(() => {
    window.phoneLink!.refused = false
    window.phoneLink!.unreachable = 0
  })
  await page.clock.runFor(10_000)
  await expect(page.getByText('Reconnecting…')).toHaveCount(0)
  await expect(failure).toHaveCount(0)
  expect((await surface.boundingBox())!.y).toBe(top)
})

// The state of the connection covers the page, above the bar of the
// workspace: no row moves and no terminal changes its size when it shows
// or goes (docs/architecture/android.md, "Terminals and recovery").
test('Reconnecting and a refused probe cover the page and move nothing', async ({
  page,
}) => {
  await page.clock.install()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(
    '/iframe.html?id=screens-android--files&viewMode=story&globals=a11y.manual:!true',
  )
  const row = page.getByText('README.md')
  await expect(row).toBeVisible()
  const first = page.getByRole('button', { name: /^docs\b/ })
  const nav = page.getByRole('navigation', { name: 'Workspace' })
  const places = async () => ({
    row: (await row.boundingBox())?.y,
    first: (await first.boundingBox())!.y,
    nav: await nav.boundingBox(),
  })
  const before = await places()
  await page.evaluate(() => {
    window.phoneLink!.unreachable = Infinity
    window.phoneLink!.close()
  })
  const reconnecting = page.getByText('Reconnecting…')
  await expect(reconnecting).toBeVisible()
  expect(await places()).toEqual(before)
  // It shows above the bar of the workspace.
  const pill = (await reconnecting.boundingBox())!
  expect(pill.y + pill.height).toBeLessThanOrEqual(before.nav!.y)

  // A probe that the PC refuses shows its failure in the same place.
  await page.evaluate(() => {
    window.phoneLink!.unreachable = 0
    window.phoneLink!.refused = true
  })
  await page.clock.runFor(10_000)
  const failure = page.getByRole('alert')
  await expect(failure).toContainText('Access denied.')
  expect(await places()).toEqual(before)
  await page.evaluate(() => (window.phoneLink!.refused = false))
  await failure.getByRole('button', { name: 'Retry' }).click()
  await expect(failure).toHaveCount(0)
  await expect(reconnecting).toHaveCount(0)
  expect(await places()).toEqual(before)
})

test('reattaching keeps the terminal grid, drops offline input and allows a real resize', async ({
  page,
}) => {
  await page.clock.install()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(files)
  const nav = page.getByRole('navigation', { name: 'Workspace' })
  const reconnecting = page.getByText('Reconnecting…')
  const sizes = () => page.evaluate(() => window.phoneLink!.resizes)
  const writes = () => page.evaluate(() => window.phoneLink!.inputs)
  await nav.getByRole('button', { name: 'Terminal', exact: true }).click()
  await page.getByRole('button', { name: 'New terminal' }).click()
  const screen = page.locator('.xterm-screen')
  const size = async () => {
    const box = await screen.boundingBox()
    return box && { width: box.width, height: box.height }
  }
  await expect(screen).toBeVisible()
  await expect.poll(async () => (await sizes()).length).toBeGreaterThan(0)
  await page.locator('.xterm-helper-textarea').focus()
  await page.clock.runFor(300)
  const terminal = await size()
  const requests = await sizes()
  const initial = requests.at(-1)!
  expect(initial.columns).toBeGreaterThan(0)
  expect(initial.rows).toBeGreaterThan(0)
  const before = await writes()
  await page.evaluate(() => {
    window.phoneLink!.unreachable = Infinity
    window.phoneLink!.close()
  })
  await expect(reconnecting).toBeVisible()
  await page.keyboard.type('drop')
  await page.clock.runFor(300)
  expect(await size()).toEqual(terminal)
  expect(await sizes()).toEqual(requests)
  expect(await writes()).toEqual(before)
  await page.evaluate(() => (window.phoneLink!.unreachable = 0))
  await page.clock.runFor(10_000)
  await expect(reconnecting).toHaveCount(0)
  await expect
    .poll(() => page.evaluate(() => window.phoneLink!.attachments))
    .toBe(2)
  await page.clock.runFor(300)
  expect(await size()).toEqual(terminal)
  expect(await sizes()).toEqual(requests)
  expect(await writes()).toEqual(before)
  await page.keyboard.type('x')
  await expect.poll(writes).toEqual([...before, 'x'])
  await page.setViewportSize({ width: 390, height: 600 })
  await expect
    .poll(async () => (await sizes()).at(-1)!.rows)
    .toBeLessThan(initial.rows)
})

// The text size of the terminals (docs/architecture/android.md, "Terminals
// and recovery"): the controls take the place of the keys in a bar of the same
// height, a step sends the new grid once, and the device keeps the size.
test('Text size zooms each terminal by one pixel with 48 px controls and no layout shift, sends the new grid once and keeps the size', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto(files)
  const nav = page.getByRole('navigation', { name: 'Workspace' })
  const sizes = () => page.evaluate(() => window.phoneLink!.resizes)
  const saved = () =>
    page.evaluate(() => localStorage.getItem('vvorkflow.terminal.zoom'))
  const fontSize = () =>
    page
      .locator('.xterm-rows')
      .evaluate((rows) => getComputedStyle(rows).fontSize)
  const open = async () => {
    await nav.getByRole('button', { name: 'Terminal', exact: true }).click()
    await page.getByRole('button', { name: 'New terminal' }).click()
    await expect(page.locator('.xterm-rows')).toBeVisible()
    await expect.poll(async () => (await sizes()).length).toBeGreaterThan(0)
  }
  await open()
  expect(await fontSize()).toBe('13px')
  const toggle = page.getByRole('button', { name: 'Text size' })
  const bar = page.getByRole('group', { name: /^(Terminal keys|Text size)$/ })
  const places = () =>
    Promise.all(
      [toggle, page.locator('[data-terminal]'), bar].map((part) =>
        part.boundingBox(),
      ),
    )
  const before = await places()
  // The toggle and the controls keep the focus in the terminal, so that the
  // soft keyboard stays open.
  const input = page.locator('.xterm-helper-textarea')
  await input.focus()
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(input).toBeFocused()
  const controls = page.getByRole('group', { name: 'Text size' })
  await expect(controls.getByRole('button')).toHaveCount(3)
  expect(await places()).toEqual(before)
  for (const control of await controls.getByRole('button').all()) {
    const box = (await control.boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(48)
    expect(box.height).toBeGreaterThanOrEqual(48)
  }

  // A step changes the font size by one pixel and sends one new grid. One
  // read of the grids, so that a late grid cannot come between its count
  // and its last entry.
  const grids = await sizes()
  const first = grids.at(-1)!
  await controls.getByRole('button', { name: 'Zoom in' }).click()
  await expect.poll(fontSize).toBe('14px')
  await expect(input).toBeFocused()
  await expect.poll(async () => (await sizes()).length).toBe(grids.length + 1)
  // Larger cells give a smaller grid: fewer rows or fewer columns, and never
  // more of either. A width can keep its rounded column count.
  const zoomed = (await sizes()).at(-1)!
  expect(zoomed.columns).toBeLessThanOrEqual(first.columns)
  expect(zoomed.rows).toBeLessThanOrEqual(first.rows)
  expect(zoomed.columns * zoomed.rows).toBeLessThan(first.columns * first.rows)
  await expect(
    controls.getByRole('button', { name: 'Reset zoom, 14px' }),
  ).toHaveText('14px')
  expect(await saved()).toBe('1')
  expect(await places()).toEqual(before)
  // The step sent no second grid in that time.
  expect(await sizes()).toHaveLength(grids.length + 1)

  // A terminal that opens after a restart takes the saved size, and Reset
  // goes back to the default.
  await page.reload()
  await open()
  expect(await fontSize()).toBe('14px')
  await input.focus()
  await toggle.click()
  await controls.getByRole('button', { name: 'Reset zoom, 14px' }).click()
  await expect.poll(fontSize).toBe('13px')
  expect(await saved()).toBeNull()
  await controls.getByRole('button', { name: 'Zoom out' }).click()
  await expect.poll(fontSize).toBe('12px')
  await expect(input).toBeFocused()
  await toggle.click()
  await expect(page.getByRole('group', { name: 'Terminal keys' })).toBeVisible()
  await expect(input).toBeFocused()
})

test('a workspace failure scrolls above navigation and Retry keeps the first row in place', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 180 })
  await page.goto(files)
  const row = page.getByRole('button', { name: /^docs\b/ })
  await expect(row).toBeVisible()
  const before = await row.boundingBox()
  await page.evaluate(() => {
    window.phoneLink!.failWatch = true
    window.phoneLink!.projects(['/home/alex/projects/atlas-api'])
  })
  const failure = page.getByRole('alert')
  await expect(failure).toContainText('Cannot read the workspace.')
  const card = await failure.evaluate((n) => {
    const box = n.parentElement!
    return [box.clientHeight, box.scrollHeight]
  })
  expect(card[0]).toBeLessThanOrEqual(90)
  expect(card[1]).toBeGreaterThan(card[0])
  expect(await row.boundingBox()).toEqual(before)
  await page.evaluate(() => {
    window.phoneLink!.failWatch = false
  })
  await failure.getByRole('button', { name: 'Retry' }).click()
  await expect(failure).toHaveCount(0)
  expect(await row.boundingBox()).toEqual(before)
})

test('a legacy workspace notice can be dismissed without moving the files', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(
    '/iframe.html?id=screens-android--workspaces&viewMode=story&globals=a11y.manual:!true',
  )
  const project = page.getByRole('button', { name: /^atlas-api/ }).first()
  await expect(project).toBeVisible()
  await page.evaluate(() => {
    window.phoneLink!.legacy = true
  })
  await project.click()
  const message = page.getByText(/This engine does not update/)
  await expect(message).toBeVisible()
  const title = page.getByRole('heading', { level: 1 })
  const before = await title.boundingBox()
  await page.getByRole('button', { name: 'Dismiss notice' }).click()
  await expect(message).toHaveCount(0)
  expect(await title.boundingBox()).toEqual(before)
})

test.describe('Touch input', () => {
  test.use({ hasTouch: true })
  test('Retry over an open terminal receives the tap and restores the session', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(files)
    await page.getByRole('button', { name: 'Terminal', exact: true }).click()
    await page.getByRole('button', { name: /\/atlas-api$/ }).click()
    const screen = page.locator('.xterm-screen')
    await expect(screen).toBeVisible()
    const end = page.getByRole('button', { name: 'End terminal' })
    await expect(end).toBeEnabled()
    await page.evaluate(() => {
      window.phoneLink!.refused = true
      window.phoneLink!.close()
    })
    const failure = page.getByRole('alert')
    await expect(failure).toContainText('Access denied.')
    await expect(screen).toBeVisible()
    await expect(end).toBeDisabled()
    const attachments = await page.evaluate(() => window.phoneLink!.attachments)
    await page.evaluate(() => {
      window.phoneLink!.refused = false
    })
    const retry = failure.getByRole('button', { name: 'Retry' })
    const box = (await retry.boundingBox())!
    const tap = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    // Put the xterm input cell directly under the center of Retry. Keep the
    // real stacking order and send a single touch at that point.
    await page.locator('.xterm-helper-textarea').evaluate((cell, point) => {
      const rect = cell.getBoundingClientRect()
      cell.style.transform = `translate(${point.x - rect.x - rect.width / 2}px, ${point.y - rect.y - rect.height / 2}px)`
    }, tap)
    await page.touchscreen.tap(tap.x, tap.y)
    await expect(failure).toHaveCount(0)
    await expect(end).toBeEnabled()
    await expect
      .poll(() => page.evaluate(() => window.phoneLink!.attachments))
      .toBeGreaterThan(attachments)
    await expect(screen).toBeVisible()
  })
})

// An open composition is an unsaved edit, as in the editor of the desktop
// (docs/conventions/design.md, "Editor", rule 8): a new text of the PC does
// not replace the content, which becomes a draft of the version it came from.
test('a new text of the PC during a composition keeps the content and shows the conflict', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(editor)
  const text = page.getByRole('textbox', { name: 'job-queue.ts' })
  await expect(text).toBeVisible()
  const before = await text.textContent()
  await text.click()
  await text.evaluate((element) =>
    element.dispatchEvent(
      new CompositionEvent('compositionstart', { bubbles: true, data: '' }),
    ),
  )
  await page.evaluate(() => window.phoneLink!.edit('from the PC\n'))
  await expect(page.getByText('The file changed on the PC.')).toBeVisible()
  await expect(text).toHaveText(before!)
  await text.evaluate((element) =>
    element.dispatchEvent(
      new CompositionEvent('compositionend', { bubbles: true, data: '' }),
    ),
  )
  await expect(text).toHaveText(before!)
  await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled()
})

// A PC on Windows gives each path in its verbatim form, which stays the key
// of each request; the app shows the plain form (docs/conventions/engine.md).
test('the paths of a PC on Windows show in their plain form in each row, top bar and option', async ({
  page,
}) => {
  const api = '\\\\?\\C:\\Users\\alex\\projects\\atlas-api'
  const web = '\\\\?\\C:\\Users\\alex\\projects\\atlas-web'
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(
    '/iframe.html?id=screens-android--workspaces-windows&viewMode=story&globals=a11y.manual:!true',
  )
  // No text of the screen, also not in a list of options, has the verbatim
  // prefix of Windows.
  const plain = async () => {
    const texts = await page.evaluate(() => [
      document.body.innerText,
      ...[...document.querySelectorAll('option')].map((o) => o.text),
    ])
    expect(texts.join('\n')).not.toContain('\\?\\')
  }
  await expect(
    page.getByText('C:\\Users\\alex\\projects\\atlas-api').first(),
  ).toBeVisible()
  await expect(
    page.getByText('\\\\nas\\projects\\client-android'),
  ).toBeVisible()
  await plain()

  await page.evaluate((paths) => window.phoneLink!.projects(paths), [api, web])
  await page
    .getByRole('button', { name: /^atlas-api/ })
    .first()
    .click()
  await expect(page.getByText('Projects and worktrees')).toBeVisible()
  await expect(
    page.getByText('develop  C:\\Users\\alex\\projects\\atlas-web'),
  ).toBeVisible()
  await plain()

  // A draft lists its worktree in the plain form, and keeps the verbatim key.
  await page
    .getByRole('button', { name: /^atlas-api/ })
    .first()
    .click()
  await page.getByText('README.md', { exact: true }).click()
  const editor = page.getByRole('textbox', { name: 'README.md' })
  await editor.focus()
  await page.keyboard.insertText('draft ')
  await page.getByRole('button', { name: 'Back' }).click()
  await page.getByRole('button', { name: 'Back' }).click()
  await expect(page.getByText('Unsaved changes')).toBeVisible()
  await expect(
    page.getByRole('button', {
      name: /^README\.md C:\\Users\\alex\\projects\\atlas-api/,
    }),
  ).toBeVisible()
  await plain()

  // The terminals, the choice of their folder, and the top bar of a terminal.
  await page.getByRole('button', { name: 'Terminal', exact: true }).click()
  await expect(page.getByLabel('Terminal folder')).toBeVisible()
  await expect(
    page.getByLabel('Terminal folder').getByRole('option', {
      name: 'C:\\Users\\alex\\projects\\atlas-web',
    }),
  ).toHaveCount(1)
  await plain()
  await page.getByLabel('Terminal folder').selectOption(web)
  await page.getByRole('button', { name: 'New terminal' }).click()
  await expect
    .poll(() => page.evaluate(() => window.phoneLink!.started))
    .toEqual([web])
  await expect(
    page.locator('header').getByText('C:\\Users\\alex\\projects\\atlas-api'),
  ).toBeVisible()
  await plain()
})

test('a read-only PC opens Files without a terminal failure or a retry', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(
    '/iframe.html?id=screens-android--read-only&viewMode=story&globals=a11y.manual:!true',
  )
  await expect(
    page.getByRole('textbox', { name: 'job-queue.ts' }),
  ).toBeVisible()
  await page.evaluate(() => window.phoneLink!.back())
  await expect(page.getByText('worker.ts', { exact: true })).toBeVisible()
  await page.evaluate(() => window.phoneLink!.back())
  await expect(page.getByText(/To use a terminal/)).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: 'Terminal', exact: true }),
  ).toBeDisabled()
  const calls = await page.evaluate(() => window.phoneLink!.requests)
  expect(
    calls.filter((method) =>
      ['workspace.resume', 'folder.open', 'session.list'].includes(method),
    ),
  ).toEqual(['workspace.resume'])
})

// The terminal folder is one of the worktrees of the workspace: when another
// client removes the chosen one, a new terminal starts in the first one.
test('a new terminal starts in a worktree of the workspace after another client removes the chosen one', async ({
  page,
}) => {
  const api = '/home/alex/projects/atlas-api'
  const web = '/home/alex/projects/atlas-web'
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(
    '/iframe.html?id=screens-android--workspaces&viewMode=story&globals=a11y.manual:!true',
  )
  await expect(page.getByText('atlas-api').first()).toBeVisible()
  await page.evaluate((paths) => window.phoneLink!.projects(paths), [api, web])
  await page
    .getByRole('button', { name: /^atlas-api/ })
    .first()
    .click()
  await expect(page.getByText('Projects and worktrees')).toBeVisible()
  const calls = await page.evaluate(() => window.phoneLink!.requests)
  expect(
    calls.filter((method) =>
      ['workspace.resume', 'folder.open', 'session.list'].includes(method),
    ),
  ).toEqual(['workspace.resume'])
  await page.getByRole('button', { name: 'Terminal', exact: true }).click()
  await page.getByLabel('Terminal folder').selectOption(web)

  const title = page.getByRole('heading', { level: 1 })
  const before = await title.boundingBox()
  await page.evaluate((paths) => window.phoneLink!.projects(paths), [api])
  await expect(page.getByLabel('Terminal folder')).toHaveCount(0)
  await expect(page.getByText(/removed these projects/)).toBeVisible()
  expect(await title.boundingBox()).toEqual(before)
  await page.getByRole('button', { name: 'Dismiss notice' }).click()
  expect(await title.boundingBox()).toEqual(before)
  await page.getByRole('button', { name: 'New terminal' }).click()
  await expect
    .poll(() => page.evaluate(() => window.phoneLink!.started))
    .toEqual([api])
})

// A local backup never loses a draft: the workspace opens with the drafts
// that the app can read, and says that the backup has others.
test('a backup with a draft that the app cannot read opens the workspace with a note', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(
    '/iframe.html?id=screens-android--workspaces&viewMode=story&globals=a11y.manual:!true',
  )
  await expect(page.getByText('atlas-api').first()).toBeVisible()
  await page.evaluate(() => {
    window.phoneLink!.state = {
      android: 1,
      drafts: [
        {
          worktree: '/home/alex/projects/atlas-api',
          path: 'README.md',
          text: 'from the phone',
          version: '1',
        },
        { worktree: '/home/alex/projects/atlas-api', path: 7 },
      ],
    }
  })
  await page
    .getByRole('button', { name: /^atlas-api/ })
    .first()
    .click()
  await expect(
    page.getByText('Some unsaved drafts on this device cannot be read.'),
  ).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'Unsaved changes' }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: /^README\.md.*atlas-api/ }),
  ).toBeVisible()
})

// The top bar of a terminal follows the title that its program sets, as a
// terminal tab of the desktop does (docs/architecture/terminals.md, rule 6).
test('the top bar of a terminal shows the title that its program sets', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(
    '/iframe.html?id=screens-android--terminal&viewMode=story&globals=a11y.manual:!true',
  )
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('pnpm test')
})

// A tap on a web address of a terminal, and Clear terminal
// (docs/architecture/android.md, "Terminals and recovery").
const terminalStory =
  '/iframe.html?id=screens-android--terminal&viewMode=story&globals=a11y.manual:!true'
const coverage = 'https://ci.example.org/atlas-api/coverage'

/** The middle of the first cell of `text` in the rows of the terminal. */
const cellOf = (page: Page, text: string) =>
  page.evaluate((text) => {
    const rows = document.querySelector('.xterm-rows')!
    const walker = document.createTreeWalker(rows, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent!.indexOf(text)
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + 1)
      const box = range.getBoundingClientRect()
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    }
    throw new Error(text + ' is not in the terminal.')
  }, text)

test.describe('a terminal on a touch screen', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test('a tap on a web address asks before opening it and a tap elsewhere focuses the terminal', async ({
    page,
  }) => {
    await page.goto(terminalStory)
    await page
      .locator('.xterm-rows')
      .getByText(/Coverage/)
      .waitFor()
    // Each press, whether the terminal keeps it from the mouse events, and
    // each focus of the input of the terminal.
    await page.evaluate(() => {
      const record = window as unknown as { presses: boolean[]; focus: number }
      record.presses = []
      record.focus = 0
      document.addEventListener('pointerdown', (event) =>
        record.presses.push(event.defaultPrevented),
      )
      document
        .querySelector('.xterm-helper-textarea')!
        .addEventListener('focus', () => record.focus++)
    })
    const record = () =>
      page.evaluate(() => {
        const { presses, focus } = window as unknown as {
          presses: boolean[]
          focus: number
        }
        return { presses, focus }
      })
    const sheet = page.getByRole('dialog')
    const link = await cellOf(page, 'https://ci')
    await page.touchscreen.tap(link.x, link.y)
    await expect(sheet.getByText(coverage, { exact: true })).toBeVisible()
    expect(await record()).toMatchObject({ presses: [true], focus: 0 })
    await sheet.getByRole('button', { name: 'Cancel' }).click()
    await expect(sheet).toHaveCount(0)

    // A scroll or a long press must neither open a link nor focus the input.
    const word = await cellOf(page, 'Coverage')
    const touch = (type: string, x: number, y: number) =>
      page.locator('.xterm-screen').dispatchEvent(type, {
        pointerType: 'touch',
        pointerId: 7,
        isPrimary: true,
        clientX: x,
        clientY: y,
        bubbles: true,
        cancelable: true,
      })
    for (const { x, y } of [word, link]) {
      await touch('pointerdown', x, y)
      await touch('pointermove', x, y + 20)
      await touch('pointerup', x, y + 20)
      // A fling can deliver only the start and end points.
      await touch('pointerdown', x, y)
      await touch('pointerup', x, y + 80)
      // A second finger can land outside the terminal during a pinch.
      await touch('pointerdown', x, y)
      await page.locator('body').dispatchEvent('pointerdown', {
        pointerType: 'touch',
        pointerId: 8,
        isPrimary: false,
      })
      await touch('pointerup', x, y)
      await touch('pointerdown', x, y)
      await page.waitForTimeout(800)
      await touch('pointerup', x, y)
    }
    await expect(sheet).toHaveCount(0)
    expect((await record()).focus).toBe(0)

    await page.touchscreen.tap(word.x, word.y)
    const input = page.locator('.xterm-helper-textarea')
    await expect(input).toBeFocused()
    expect((await record()).presses.at(-1)).toBe(false)
    await expect(sheet).toHaveCount(0)

    // Android Back can dismiss the keyboard without a blur. Keep the
    // focus for hardware keys and restore the soft keyboard only on a tap.
    await page.evaluate(() =>
      window.dispatchEvent(new Event('vvorkflow-ime-hidden')),
    )
    await touch('pointerdown', word.x, word.y)
    await touch('pointerup', word.x, word.y + 27)
    await expect(input).toBeFocused()
    await expect(input).toHaveAttribute('inputmode', 'none')
    await page.touchscreen.tap(word.x, word.y)
    await expect(input).not.toHaveAttribute('inputmode', 'none')
    await expect(input).toBeFocused()

    await page.touchscreen.tap(link.x, link.y)
    await sheet.getByRole('button', { name: 'Open link' }).click()
    await expect(sheet).toHaveCount(0)
    expect(await page.evaluate(() => window.phoneLink!.openedLinks)).toEqual([
      coverage,
    ])
  })

  test('a pinch of two fingers zooms the terminal, and neither scrolls it nor reaches the program', async ({
    page,
    browserName,
  }) => {
    test.skip(
      browserName !== 'chromium',
      'The touch points of the DevTools protocol are only in Chromium.',
    )
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto(files)
    const nav = page.getByRole('navigation', { name: 'Workspace' })
    await nav.getByRole('button', { name: 'Terminal', exact: true }).click()
    await page.getByRole('button', { name: 'New terminal' }).click()
    const rows = page.locator('.xterm-rows')
    await expect(rows).toBeVisible()
    const fontSize = () =>
      rows.evaluate((rows) => parseFloat(getComputedStyle(rows).fontSize))
    const inputs = () => page.evaluate(() => window.phoneLink!.inputs.join(''))
    const cdp = await page.context().newCDPSession(page)
    const touch = (
      type: 'touchStart' | 'touchMove' | 'touchEnd',
      points: { x: number; y: number }[],
    ) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: points.map((point, id) => ({ ...point, id })),
      })
    const box = (await page.locator('[data-terminal]').boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2

    // xterm.js scrolls by the touch events that reach the document: count
    // them there, after the listeners of the page.
    await page.evaluate(() => {
      const seen = window as unknown as { moves: number; ends: number }
      seen.moves = 0
      seen.ends = 0
      document.addEventListener('touchmove', () => seen.moves++)
      document.addEventListener('touchend', () => seen.ends++)
    })
    const seen = () =>
      page.evaluate(() => {
        const { moves, ends } = window as unknown as {
          moves: number
          ends: number
        }
        return { moves, ends }
      })
    // One finger scrolls.
    await touch('touchStart', [{ x, y }])
    for (let d = 10; d <= 50; d += 10)
      await touch('touchMove', [{ x, y: y - d }])
    await touch('touchEnd', [])
    expect(await seen()).toEqual({ moves: 5, ends: 1 })
    const sent = await inputs()

    // Two fingers that move apart, and also up, only zoom.
    await touch('touchStart', [
      { x: x - 20, y },
      { x: x + 20, y },
    ])
    for (let d = 25; d <= 120; d += 5)
      await touch('touchMove', [
        { x: x - d, y: y - d },
        { x: x + d, y: y - d },
      ])
    await touch('touchEnd', [])
    // No move of the pinch reaches xterm.js, and the lift of its fingers does.
    const pinched = await seen()
    expect(pinched.moves).toBe(5)
    expect(pinched.ends).toBeGreaterThan(1)
    await expect.poll(fontSize).toBeGreaterThan(13)
    expect(
      Number(
        await page.evaluate(() =>
          localStorage.getItem('vvorkflow.terminal.zoom'),
        ),
      ),
    ).toBe((await fontSize()) - 13)
    await page.waitForTimeout(300)
    expect(await inputs()).toBe(sent)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await checkPinchInSettings(page, 'Terminal text size', await fontSize())
  })
})

/** Back from a terminal or a file in src, its list, then the workspace. */
async function checkPinchInSettings(page: Page, label: string, size: number) {
  for (let step = 0; step < 3; step++)
    await page.getByRole('button', { name: 'Back', exact: true }).click()
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByRole('group', { name: label })).toContainText(
    size + 'px',
  )
}

test.describe('a file on a touch screen', () => {
  test.use({ hasTouch: true })

  test('a pinch of two fingers zooms the text of a file and does not scroll it', async ({
    page,
    browserName,
  }) => {
    test.skip(
      browserName !== 'chromium',
      'The touch points of the DevTools protocol are only in Chromium.',
    )
    await page.setViewportSize({ width: 320, height: 400 })
    await page.goto(files)
    await page.getByText('src', { exact: true }).click()
    await page.getByText('job-queue.ts', { exact: true }).click()
    const text = page.locator('.cm-content')
    await expect(text).toBeVisible()
    const fontSize = () =>
      text.evaluate((content) => parseFloat(getComputedStyle(content).fontSize))
    const scrolled = () =>
      page.locator('.cm-scroller').evaluate((scroller) => scroller.scrollTop)
    const cdp = await page.context().newCDPSession(page)
    const touch = (
      type: 'touchStart' | 'touchMove' | 'touchEnd',
      points: { x: number; y: number }[],
    ) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: points.map((point, id) => ({ ...point, id })),
      })
    const box = (await page.locator('.cm-scroller').boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    // The file is longer than the view, so a scroll would show.
    expect(
      await page
        .locator('.cm-scroller')
        .evaluate((scroller) => scroller.scrollHeight - scroller.clientHeight),
    ).toBeGreaterThan(0)
    const before = await scrolled()
    // Two fingers that move apart, and also up, only zoom.
    await touch('touchStart', [
      { x: x - 20, y },
      { x: x + 20, y },
    ])
    for (let d = 25; d <= 100; d += 5)
      await touch('touchMove', [
        { x: x - d, y: y - d / 2 },
        { x: x + d, y: y - d / 2 },
      ])
    await touch('touchEnd', [])
    await expect.poll(fontSize).toBeGreaterThan(16)
    expect(await scrolled()).toBe(before)
    expect(
      Number(
        await page.evaluate(() => localStorage.getItem('vvorkflow.text.zoom')),
      ),
    ).toBe((await fontSize()) - 16)
    await expect(
      page.getByRole('textbox', { name: 'job-queue.ts' }),
    ).not.toBeFocused()
    // One finger still scrolls the file.
    await touch('touchStart', [{ x, y }])
    for (let d = 10; d <= 120; d += 10)
      await touch('touchMove', [{ x, y: y - d }])
    await touch('touchEnd', [])
    await expect.poll(scrolled).toBeGreaterThan(before)
    await checkPinchInSettings(page, 'File text size', await fontSize())
  })
})

test('Clear terminal clears the screen of the session, but not while End terminal asks', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(terminalStory)
  const rows = page.locator('.xterm-rows')
  await expect(rows).toContainText('Coverage report')
  const clear = page.getByRole('button', { name: 'Clear terminal' })
  await page.getByRole('button', { name: 'End terminal' }).click()
  await expect(clear).toBeDisabled()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await clear.click()
  await expect(rows).not.toContainText('Coverage report')
})

// Quick Open of a workspace (docs/architecture/android.md, "Workspaces and
// files"): the files of the worktrees for a name or a path, as the desktop
// lists them.
const files =
  '/iframe.html?id=screens-android--files&viewMode=story&globals=a11y.manual:!true'

test('Quick Open finds a file by its name, keeps its places, and opens the file', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(files)
  await expect(page.getByText('README.md')).toBeVisible()
  await page.getByRole('button', { name: 'Quick Open' }).click()
  const input = page.getByRole('searchbox', { name: 'File name or path' })
  await expect(input).toBeFocused()
  const place = async () => (await input.boundingBox())?.y
  const top = await place()
  // One worktree needs no choice of worktrees.
  await expect(page.getByRole('combobox', { name: 'Worktree' })).toHaveCount(0)

  await input.fill('job')
  const queue = page.getByRole('button', { name: 'job-queue.ts src' })
  await expect(queue).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'job-queue.test.ts tests' }),
  ).toBeVisible()
  await input.fill('nothing of this name')
  await expect(page.getByText('No matching files.')).toBeVisible()
  expect(await place()).toBe(top)

  // A new text replaces the list of the text before, which still waits.
  await page.evaluate(() => (window.phoneLink!.hold = true))
  await input.fill('job')
  await expect
    .poll(() => page.evaluate(() => window.phoneLink!.searches.at(-1)))
    .toBe('job')
  await input.fill('worker')
  await expect
    .poll(() => page.evaluate(() => window.phoneLink!.searches.at(-1)))
    .toBe('worker')
  await page.evaluate(() => window.phoneLink!.answer())
  await expect(
    page.getByRole('button', { name: 'worker.ts src' }),
  ).toBeVisible()
  await expect(queue).toHaveCount(0)
  expect(await place()).toBe(top)

  await page.getByRole('button', { name: 'worker.ts src' }).click()
  await expect(page.getByRole('textbox', { name: 'worker.ts' })).toBeVisible()
  // Back from the file goes to its folder.
  await page.evaluate(() => window.phoneLink!.back())
  await expect(page.getByRole('heading', { name: 'src' })).toBeVisible()
})

test('Quick Open of more than one worktree lists them all and can take one', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(files)
  await expect(page.getByText('README.md')).toBeVisible()
  await page.evaluate(() =>
    window.phoneLink!.projects([
      '/home/alex/projects/atlas-api',
      '/home/alex/projects/atlas-web',
    ]),
  )
  await page.getByRole('button', { name: 'Quick Open' }).click()
  const trees = page.getByRole('combobox', { name: 'Worktree' })
  await expect(trees).toHaveValue('')
  await expect(trees.locator('option:checked')).toHaveText('All worktrees')
  await page
    .getByRole('searchbox', { name: 'File name or path' })
    .fill('readme')
  const list = page.getByRole('list', { name: 'Files' })
  const rows = list.getByRole('button')
  const both = [
    'README.md/home/alex/projects/atlas-api',
    'README.md/home/alex/projects/atlas-web',
  ]
  await expect(rows).toHaveText(both)
  // The list of all the worktrees keeps their names until the new list comes.
  const asked = () => page.evaluate(() => window.phoneLink!.searches.length)
  const before = await asked()
  await page.evaluate(() => (window.phoneLink!.hold = true))
  await trees.selectOption({ label: 'atlas-web · develop' })
  await expect.poll(asked).toBe(before + 1)
  await expect(rows).toHaveText(both)
  await page.evaluate(() => window.phoneLink!.answer())
  await expect(rows).toHaveCount(1)
  await expect(
    list.getByRole('button', { name: 'README.md', exact: true }),
  ).toBeVisible()

  // The chosen worktree leaves the workspace: the list has all the others.
  await page.evaluate(() => {
    window.phoneLink!.hold = false
    window.phoneLink!.projects([
      '/home/alex/projects/atlas-api',
      '/home/alex/projects/atlas-docs',
      '/home/alex/projects/atlas-web',
    ])
  })
  await expect(trees.locator('option')).toHaveCount(4)
  await trees.selectOption({ label: 'atlas-docs · develop' })
  await expect(rows).toHaveText(['README.md'])
  await page.evaluate(() =>
    window.phoneLink!.projects([
      '/home/alex/projects/atlas-api',
      '/home/alex/projects/atlas-web',
    ]),
  )
  await expect(trees).toHaveValue('')
  await expect(rows).toHaveText(both)
})

test('Quick Open asks only for whole Korean syllables, and Back closes it while its list waits', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Android System WebView is Chromium.')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(files)
  await expect(page.getByText('README.md')).toBeVisible()
  await page.getByRole('button', { name: 'Quick Open' }).click()
  const input = page.getByRole('searchbox', { name: 'File name or path' })
  await expect(input).toBeFocused()
  // CDP gives Chromium the composition, as Android System WebView gets it
  // from the soft keyboard.
  const client = await page.context().newCDPSession(page)
  const compose = (text: string) =>
    client.send('Input.imeSetComposition', {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    })
  const commit = (text: string) => client.send('Input.insertText', { text })
  // The syllables stay open longer than the pause before a query.
  const pause = () =>
    page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 150)))
  for (const step of ['ㅎ', '하', '한']) {
    await compose(step)
    await pause()
  }
  await commit('한')
  for (const step of ['ㄱ', '구', '국']) await compose(step)
  await commit('국')
  await expect(input).toHaveValue('한국')
  const list = page.getByRole('list', { name: 'Files' })
  await expect(list.getByRole('button')).toHaveCount(1)
  await expect(
    list.getByRole('button', { name: '한국어-안내.md docs' }),
  ).toBeVisible()
  const searches = await page.evaluate(() => window.phoneLink!.searches)
  expect(searches.at(-1)).toBe('한국')
  expect(
    searches.filter((query) => !['', '한', '한국'].includes(query)),
  ).toEqual([])

  await page.evaluate(() => (window.phoneLink!.hold = true))
  await input.fill('worker')
  await expect
    .poll(() => page.evaluate(() => window.phoneLink!.searches.at(-1)))
    .toBe('worker')
  await page.evaluate(() => window.phoneLink!.back())
  await expect(input).toHaveCount(0)
  await expect(page.getByText('README.md')).toBeVisible()
  // The list that comes after Back opens nothing.
  await page.evaluate(() => window.phoneLink!.answer())
  await expect(page.getByRole('button', { name: 'Quick Open' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'worker.ts' })).toHaveCount(0)
})

// The text search of a workspace (docs/architecture/android.md, "Workspaces
// and files"): the matches of the files of its worktrees, read-only.
const searchbox = (page: Page) =>
  page.getByRole('searchbox', { name: 'Text to find' })
// The count of the search, in the screen of the search: the page also has
// the live region of the connection, which stays.
const searchStatus = (page: Page) =>
  page
    .locator('div:has(> form [aria-label="Text to find"])')
    .getByRole('status')
async function openSearch(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(files)
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await expect(searchbox(page)).toBeFocused()
}
/** Types `text` and presses Enter, as the Search key of a soft keyboard. */
async function searchFor(page: Page, text: string) {
  await searchbox(page).fill(text)
  await searchbox(page).press('Enter')
}

test('Search finds a text page by page, opens a match at its line, and Back goes to the matches', async ({
  page,
}) => {
  await openSearch(page)
  const status = searchStatus(page)
  // Typing does not search: a search of a large workspace takes the PC
  // seconds, so it starts on Enter.
  await searchbox(page).fill('RETRY_DELAY_MS')
  await page.waitForTimeout(500)
  expect(await page.evaluate(() => window.phoneLink!.textSearches)).toEqual([])
  await expect(status).toHaveText('')
  await searchbox(page).press('Enter')
  await expect(status).toHaveText('3 results in 2 files.')
  const results = page.getByRole('list', { name: 'Results' })
  // Each file of a page comes under its name, in the order of the engine.
  await expect(results.locator('li > span.font-medium')).toHaveText([
    '한국어-안내.md',
    'job-queue.ts',
  ])
  expect(await page.evaluate(() => window.phoneLink!.textSearches)).toEqual([
    'RETRY_DELAY_MS',
  ])
  const line14 = results.getByRole('button', {
    name: /^job-queue\.ts, line 14\b/,
  })
  await expect(line14).toContainText(
    'const RETRY_DELAY_MS = 250 // doubled on each attempt',
  )
  await expect(line14.locator('mark')).toHaveText('RETRY_DELAY_MS')

  // The match opens at its line, which the editor shows in the middle.
  await results
    .getByRole('button', { name: /^job-queue\.ts, line 66\b/ })
    .click()
  const editor = page.getByRole('textbox', { name: 'job-queue.ts' })
  await expect(editor).toBeVisible()
  const line = page.locator('.cm-line', {
    hasText: 'await sleep(RETRY_DELAY_MS * 2 ** (job.attempts - 1))',
  })
  await expect(line).toBeInViewport()
  await expect(
    page.locator('.cm-line', {
      hasText: "import { EventEmitter } from 'node:events'",
    }),
  ).not.toBeInViewport()
  // The editor takes no focus, so the soft keyboard stays closed.
  await expect(editor).not.toBeFocused()

  // Back goes to the matches as they were, and then to the files.
  await page.evaluate(() => window.phoneLink!.back())
  await expect(status).toHaveText('3 results in 2 files.')
  await expect(searchbox(page)).toHaveValue('RETRY_DELAY_MS')
  expect(
    await page.evaluate(() => window.phoneLink!.textSearches),
  ).toHaveLength(1)
  await page.evaluate(() => window.phoneLink!.back())
  await expect(searchbox(page)).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'src' })).toBeVisible()
})

test('Search takes the case, whole words and regular expressions, and Clear empties it', async ({
  page,
}) => {
  await openSearch(page)
  const status = searchStatus(page)
  const toggle = (name: string) => page.getByRole('button', { name })
  // A toggle runs the query again only after a search.
  await toggle('Match case').click()
  await toggle('Match case').click()
  await searchFor(page, 'retry_delay_ms')
  await expect(status).toHaveText('3 results in 2 files.')
  expect(await page.evaluate(() => window.phoneLink!.textSearches)).toEqual([
    'retry_delay_ms',
  ])
  await toggle('Match case').click()
  await expect(toggle('Match case')).toHaveAttribute('aria-pressed', 'true')
  await expect(status).toHaveText('No results.')
  await toggle('Match case').click()
  await expect(status).toHaveText('3 results in 2 files.')

  await searchFor(page, 'MAX')
  await expect(status).toHaveText('2 results in 1 file.')
  await toggle('Match whole word').click()
  await expect(status).toHaveText('No results.')
  await toggle('Match whole word').click()

  await toggle('Use regular expression').click()
  await searchFor(page, 'MAX_\\w+ \\* 2')
  await expect(status).toHaveText('No results.')
  await searchFor(page, 'RETRY_\\w+ \\* 2')
  await expect(status).toHaveText('1 result in 1 file.')
  // The PC refuses an expression that is not valid, with the reason.
  await searchFor(page, 'RETRY_(')
  await expect(
    page.getByText('The query is not a valid expression: RETRY_('),
  ).toBeVisible()

  await toggle('Clear').click()
  await expect(searchbox(page)).toHaveValue('')
  await expect(status).toHaveText('')
  await expect(
    page.getByRole('list', { name: 'Results' }).getByRole('button'),
  ).toHaveCount(0)
})

test('Search takes the Korean text that the IME commits, on Enter', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Android System WebView is Chromium.')
  await openSearch(page)
  // CDP gives Chromium the composition, as Android System WebView gets it
  // from the soft keyboard.
  const client = await page.context().newCDPSession(page)
  const compose = (text: string) =>
    client.send('Input.imeSetComposition', {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    })
  for (const step of ['ㄱ', '기', '긷', '기다']) await compose(step)
  await client.send('Input.insertText', { text: '기다' })
  await expect(searchbox(page)).toHaveValue('기다')
  expect(await page.evaluate(() => window.phoneLink!.textSearches)).toEqual([])
  await page.keyboard.press('Enter')
  await expect(searchStatus(page)).toHaveText('1 result in 1 file.')
  await expect(
    page.getByRole('button', { name: /^한국어-안내\.md, line 3\b/ }),
  ).toBeVisible()
  expect(await page.evaluate(() => window.phoneLink!.textSearches)).toEqual([
    '기다',
  ])
})

// The events of one tap of the Search key of Gboard in a Korean
// composition, in the order of Android System WebView: the submit comes
// before the end of the composition.
test('the Search key in a composition searches the committed word once, and an IME Enter does not search', async ({
  page,
}) => {
  await openSearch(page)
  const searches = () => page.evaluate(() => window.phoneLink!.textSearches)
  // Each step is an event type and its data: `compose` sets the composed
  // text, as the IME does, and `submit` submits the form, as the implicit
  // submit of the Search key does.
  const fire = (steps: [string, string?][]) =>
    page.evaluate((steps) => {
      const field = document.querySelector<HTMLInputElement>(
        'input[aria-label="Text to find"]',
      )!
      const setValue = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )!.set!
      for (const [type, data = ''] of steps) {
        if (type === 'compose') {
          setValue.call(field, data)
          field.dispatchEvent(
            new InputEvent('input', {
              bubbles: true,
              isComposing: true,
              inputType: 'insertCompositionText',
              data,
            }),
          )
        } else if (type.startsWith('composition'))
          field.dispatchEvent(
            new CompositionEvent(type, { bubbles: true, data }),
          )
        else if (type.startsWith('key'))
          field.dispatchEvent(
            new KeyboardEvent(type, {
              bubbles: true,
              key: data,
              isComposing: true,
            }),
          )
        else if (type === 'beforeinput')
          field.dispatchEvent(
            new InputEvent(type, {
              bubbles: true,
              cancelable: true,
              inputType: data,
            }),
          )
        else if (type === 'submit') field.form!.requestSubmit()
      }
    }, steps)
  await fire([
    ['compositionstart'],
    ...['ㅅ', '시', '실', '실ㅎ', '실해', '실행'].map(
      (text): [string, string] => ['compose', text],
    ),
    ['keydown', 'Enter'],
    ['beforeinput', 'insertLineBreak'],
    ['keyup', 'Enter'],
    ['submit'],
    ['keydown', 'Process'],
  ])
  // The submit waits for the end of the composition.
  await page.waitForTimeout(300)
  expect(await searches()).toEqual([])
  await fire([['compositionend', '실행']])
  await expect(searchStatus(page)).toHaveText('1 result in 1 file.')
  await page.waitForTimeout(300)
  expect(await searches()).toEqual(['실행'])

  // An Enter that ends a composition, as on a desktop, sends no submit.
  await fire([
    ['compositionstart'],
    ['compose', '다시'],
    ['keydown', 'Enter'],
    ['compositionend', '다시'],
  ])
  await page.waitForTimeout(300)
  expect(await searches()).toEqual(['실행'])
  // A plain Enter searches, and each Enter searches again.
  await searchbox(page).press('Enter')
  await expect.poll(searches).toEqual(['실행', '다시'])
  await searchbox(page).press('Enter')
  await expect.poll(searches).toEqual(['실행', '다시', '다시'])
})

test('a new search and Back stop the search on the PC while its page waits', async ({
  page,
}) => {
  await openSearch(page)
  await page.evaluate(() => (window.phoneLink!.holdMore = true))
  await searchFor(page, 'RETRY_DELAY_MS')
  const results = page.getByRole('list', { name: 'Results' })
  // The first page shows while the next one waits.
  await expect(results.getByRole('button')).toHaveCount(1)
  await expect(searchStatus(page)).toHaveText('Searching…')
  const cancels = () => page.evaluate(() => window.phoneLink!.cancels)
  expect(await cancels()).toEqual([])
  await searchFor(page, 'MAX_ATTEMPTS')
  await expect.poll(cancels).toEqual([1])
  await expect(
    results.getByRole('button', { name: /MAX_ATTEMPTS/ }).first(),
  ).toBeVisible()
  await searchFor(page, 'RETRY_DELAY_MS')
  await expect(results.getByRole('button')).toHaveCount(1)
  await page.evaluate(() => window.phoneLink!.back())
  await expect(searchbox(page)).toHaveCount(0)
  await expect.poll(cancels).toEqual([1, 3])
})

// The git status and the changes of a workspace (docs/architecture/android.md,
// "Workspaces and files"): the marks of the desktop Explorer, and the unified
// diff of the desktop, read-only.
test('the files show the git status of the Explorer, with its name for screen readers', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(files)
  const row = (name: string) => page.getByRole('button', { name })
  await expect(row('src , contains modified files')).toBeVisible()
  await expect(row('docs , contains deleted files')).toBeVisible()
  await expect(row('tests')).toBeVisible()
  await expect(
    row('src , contains modified files').locator('[data-git-status]'),
  ).toHaveAttribute('data-git-status', 'modified')
  await row('src , contains modified files').click()
  await expect(row('job-queue.ts , modified')).toBeVisible()
  await expect(row('worker.ts , added')).toBeVisible()
})

test('Changes lists the changed files, and a file shows its changes in one read-only column', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(files)
  await page.getByRole('button', { name: 'Changes' }).click()
  const row = (name: string) => page.getByRole('button', { name })
  for (const name of [
    'events.ndjson data , modified',
    'old-guide.md docs , deleted',
    'notes , contains untracked files',
    'job-queue.ts src , modified',
    'worker.ts src , added',
  ])
    await expect(row(name)).toBeVisible()
  // An ignored folder is no change.
  await expect(page.getByText('dist')).toHaveCount(0)

  await row('job-queue.ts src , modified').click()
  const diff = page.getByRole('textbox', { name: 'Changes of job-queue.ts' })
  await expect(diff).toHaveAttribute('aria-readonly', 'true')
  await expect(diff).toHaveAttribute('contenteditable', 'false')
  // The line of HEAD, then the line that replaces it, with line numbers.
  const removed = page.locator('.cm-deletedChunk', {
    hasText: 'const RETRY_DELAY_MS = 100',
  })
  const added = page.locator('.cm-changedLine', {
    hasText: 'const RETRY_DELAY_MS = 250',
  })
  await expect(removed).toBeVisible()
  await expect(added).toBeVisible()
  expect((await removed.boundingBox())!.y).toBeLessThan(
    (await added.boundingBox())!.y,
  )
  await expect(page.locator('.cm-lineNumbers')).toBeVisible()
  // A long line scrolls sideways and does not wrap.
  const scroller = page.locator('.cm-scroller')
  expect(
    await scroller.evaluate(
      (element) => element.scrollWidth > element.clientWidth,
    ),
  ).toBe(true)

  await page.evaluate(() => window.phoneLink!.back())
  await row('old-guide.md docs , deleted').click()
  await expect(
    page.locator('.cm-deletedChunk', { hasText: 'This page moved' }),
  ).toBeVisible()
  await page.evaluate(() => window.phoneLink!.back())
  await row('events.ndjson data , modified').click()
  await expect(
    page.getByText(
      'This diff has 24,003 lines, more than the 20,000 that the phone shows. Open the file on the PC to see its changes.',
    ),
  ).toBeVisible()
  await page.evaluate(() => window.phoneLink!.back())
  // An untracked folder opens in the files.
  await row('notes , contains untracked files').click()
  await expect(page.getByRole('heading', { name: 'notes' })).toBeVisible()
})

test('Changes and a diff watch only the worktrees that they show, and the folder keeps its watch', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(files)
  await expect(page.getByText('README.md')).toBeVisible()
  const api = 'worktree.watch /home/alex/projects/atlas-api'
  const web = '/home/alex/projects/atlas-web'
  await page.evaluate(
    (paths) => window.phoneLink!.projects(paths),
    ['/home/alex/projects/atlas-api', web],
  )
  const watches = () => page.evaluate(() => window.phoneLink!.watches)
  await expect.poll(watches).toEqual([api])
  const log = [api]
  const next = async (request: string) => {
    log.push(request)
    await expect.poll(watches).toEqual(log)
  }

  // Changes watches each worktree; the worktree of the folder stays watched.
  await page.getByRole('button', { name: 'Changes' }).click()
  await expect(page.getByRole('heading', { name: /^atlas-web/ })).toBeVisible()
  await next('worktree.watch ' + web)
  // The diff of a file in atlas-api watches only atlas-api.
  await page
    .getByRole('button', { name: 'job-queue.ts src , modified' })
    .first()
    .click()
  await expect(
    page.getByRole('textbox', { name: 'Changes of job-queue.ts' }),
  ).toBeVisible()
  await next('worktree.unwatch ' + web)
  await page.evaluate(() => window.phoneLink!.back())
  await expect(page.getByRole('heading', { name: 'Changes' })).toBeVisible()
  await next('worktree.watch ' + web)
  await page.evaluate(() => window.phoneLink!.back())
  await expect(page.getByRole('button', { name: 'Changes' })).toBeVisible()
  await next('worktree.unwatch ' + web)
})

test('a diff with more removed lines than the phone draws shows its size and draws none of them', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(files)
  await page.getByRole('button', { name: 'Changes' }).click()
  // 2,500 removed lines of 9,900: the diff makes one deleted chunk of them,
  // which the editor would draw also out of sight.
  await page
    .getByRole('button', { name: 'ticks.ndjson data , modified' })
    .click()
  await expect(
    page.getByText(
      'This diff has 2,500 removed lines, more than the 2,000 that the phone shows. Open the file on the PC to see its changes.',
    ),
  ).toBeVisible()
  await expect(page.locator('.cm-editor')).toHaveCount(0)
  expect(await page.locator('.cm-deletedChunk *').count()).toBe(0)
  // A diff under the limit draws its deleted chunk.
  await page.evaluate(() => window.phoneLink!.back())
  await page
    .getByRole('button', { name: 'job-queue.ts src , modified' })
    .click()
  await expect(
    page.locator('.cm-deletedChunk', { hasText: 'const RETRY_DELAY_MS = 100' }),
  ).toBeVisible()
})

test('the first lists of Changes show together, so that no section moves when a list comes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(files)
  await expect(page.getByText('README.md')).toBeVisible()
  // Two worktrees with no list yet: each list waits for its reply.
  const web = '/home/alex/projects/atlas-web'
  const docs = '/home/alex/projects/atlas-docs'
  await page.evaluate(
    ([first, second]) => {
      window.phoneLink!.statusHeld = [first, second]
      window.phoneLink!.projects([first, second])
    },
    [web, docs],
  )
  await page.getByRole('button', { name: 'Changes' }).click()
  const reading = page.getByText('Reading the changes…')
  const sections = page.getByRole('heading', { level: 2 })
  await expect(reading).toHaveCount(1)
  // The second list comes first: the view still waits for the first.
  await page.evaluate((path) => window.phoneLink!.reply(path), docs)
  await page.waitForTimeout(300)
  await expect(reading).toHaveCount(1)
  await expect(sections).toHaveCount(0)
  await page.evaluate((path) => window.phoneLink!.reply(path), web)
  const second = page.getByRole('heading', { name: /^atlas-docs/ })
  await expect(second).toBeVisible()
  const top = (await second.boundingBox())!.y
  await expect(sections).toHaveCount(2)
  await expect(reading).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: 'job-queue.ts src , modified' }),
  ).toHaveCount(2)
  expect((await second.boundingBox())!.y).toBe(top)
})

const markdown =
  '/iframe.html?id=screens-android--markdown&viewMode=story&globals=a11y.manual:!true'

// The text size of the files (docs/architecture/android.md, "Text size"):
// the editor, the preview and the diff show one size, which the device keeps.
test('Text size in More options zooms the editor, the preview and the diff together, keeps the place and the focus, and keeps the size', async ({
  page,
}) => {
  // The width of a common phone, where Preview stays in the top bar.
  await page.setViewportSize({ width: 360, height: 640 })
  await page.goto(markdown)
  const region = page.getByRole('region', { name: 'Markdown preview' })
  await expect(region.getByRole('heading', { name: 'Atlas API' })).toBeVisible()
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const saved = () =>
    page.evaluate(() => localStorage.getItem('vvorkflow.text.zoom'))
  const text = page.locator('.cm-content')
  const font = (property: 'fontSize' | 'lineHeight') =>
    text.evaluate(
      (content, property) => getComputedStyle(content)[property],
      property,
    )
  await button('Edit').click()
  const editor = page.getByRole('textbox', { name: 'README.md' })
  await editor.focus()
  // The end of the text, which macOS reaches with Command and the down arrow.
  const end = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End'
  await page.keyboard.press(end)
  await page.keyboard.insertText(' draft')

  // At most three actions after the title, so that the name stays readable.
  const bar = page.locator('header')
  await expect(bar.getByRole('button')).toHaveCount(4)
  for (const name of ['Back', 'Preview', 'More options', 'Save']) {
    const box = (await button(name).boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(360)
    expect(box.width).toBeGreaterThanOrEqual(48)
  }
  expect(await font('fontSize')).toBe('16px')
  expect(await font('lineHeight')).toBe('24px')

  // More options and Text size keep the focus in the editor.
  const more = button('More options')
  await more.click()
  await expect(more).toHaveAttribute('aria-expanded', 'true')
  await expect(button('Discard changes')).toBeVisible()
  await expect(button('Text size')).toHaveAttribute('aria-pressed', 'false')
  await expect(editor).toBeFocused()
  await button('Text size').click()
  await expect(more).toHaveAttribute('aria-expanded', 'false')
  await expect(editor).toBeFocused()
  const controls = page.getByRole('group', { name: 'Text size' })
  await expect(controls.getByRole('button')).toHaveCount(3)
  for (const control of await controls.getByRole('button').all()) {
    const box = (await control.boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(48)
    expect(box.height).toBeGreaterThanOrEqual(48)
  }
  for (let step = 0; step < 4; step++)
    await controls.getByRole('button', { name: 'Zoom in' }).click()
  await expect.poll(() => font('fontSize')).toBe('20px')
  // The line height grows with the text, and the caret stays in view.
  expect(await font('lineHeight')).toBe('30px')
  await expect(editor).toBeFocused()
  // The editor draws the caret of the browser, at the selection.
  const caret = () =>
    page.evaluate(() => {
      const range = getSelection()!.getRangeAt(0)
      const box = range.getClientRects()[0] ?? range.getBoundingClientRect()
      const view = document
        .querySelector('.cm-scroller')!
        .getBoundingClientRect()
      return box.top >= view.top && box.bottom <= view.bottom
    })
  await expect.poll(caret).toBe(true)
  expect(await saved()).toBe('4')
  const scroller = page.locator('.cm-scroller')
  const topLine = () =>
    scroller.evaluate((element) => {
      const box = element.getBoundingClientRect()
      const at = document.elementFromPoint(
        box.left + box.width / 2,
        box.top + 4,
      )
      return at?.closest('.cm-line')?.textContent
    })
  // The editor applies a scroll at its next frames: read after they pass.
  const settled = () =>
    page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
          ),
        ),
    )
  // The editor draws the lines of a new place at its next frames.
  const scrollThird = async () => {
    await scroller.evaluate((element) =>
      element.scrollTo(0, element.scrollHeight / 3),
    )
    expect(
      await scroller.evaluate((element) => element.scrollTop),
    ).toBeGreaterThan(0)
    await settled()
  }

  // A caret out of view stays there: a new size keeps the line at the top.
  await scrollThird()
  await expect.poll(caret).toBe(false)
  const focusedLine = await topLine()
  expect(focusedLine).toBeTruthy()
  await controls.getByRole('button', { name: 'Zoom in' }).click()
  await expect.poll(() => font('fontSize')).toBe('21px')
  await expect(editor).toBeFocused()
  await settled()
  expect(await topLine()).toBe(focusedLine)
  await controls.getByRole('button', { name: 'Zoom out' }).click()
  await expect.poll(() => font('fontSize')).toBe('20px')

  // A scroll while the text settles after a new size counts when it
  // settles: the next size keeps the line at the top and the caret out of
  // view.
  await settled()
  await page.keyboard.press(end)
  await expect.poll(caret).toBe(true)
  await settled()
  // Scroll once, in the first frame in which the new size has grown the text
  // and placed the caret in view, while the text still settles.
  await text.evaluate((content) => {
    const scroller = content.closest('.cm-scroller')!
    const size = getComputedStyle(content).fontSize
    const height = scroller.scrollHeight
    const watch = () => {
      const range = getSelection()!.getRangeAt(0)
      const box = range.getClientRects()[0] ?? range.getBoundingClientRect()
      const view = scroller.getBoundingClientRect()
      if (
        getComputedStyle(content).fontSize === size ||
        scroller.scrollHeight <= height ||
        box.top < view.top ||
        box.bottom > view.bottom
      )
        requestAnimationFrame(watch)
      else scroller.scrollTo(0, scroller.scrollHeight / 3)
    }
    requestAnimationFrame(watch)
  })
  await controls.getByRole('button', { name: 'Zoom in' }).click()
  await expect.poll(() => font('fontSize')).toBe('21px')
  await expect
    .poll(() =>
      scroller.evaluate((element) =>
        Math.abs(element.scrollTop - element.scrollHeight / 3),
      ),
    )
    .toBeLessThan(2)
  await settled()
  expect(await caret()).toBe(false)
  const scrolledLine = await topLine()
  await controls.getByRole('button', { name: 'Zoom out' }).click()
  await expect.poll(() => font('fontSize')).toBe('20px')
  await settled()
  expect(await topLine()).toBe(scrolledLine)
  expect(await caret()).toBe(false)

  // A caret in view stays in view through quick sizes.
  await page.keyboard.press(end)
  await expect.poll(caret).toBe(true)
  for (const [name, size] of [
    ['Zoom in', '21px'],
    ['Zoom in', '22px'],
    ['Zoom in', '23px'],
    ['Zoom out', '22px'],
    ['Zoom out', '21px'],
    ['Zoom out', '20px'],
  ]) {
    await controls.getByRole('button', { name }).click()
    await expect.poll(() => font('fontSize')).toBe(size)
    await expect.poll(caret).toBe(true)
  }
  await settled()
  expect(await caret()).toBe(true)

  // A size that changes while the preview shows keeps the top line of the
  // editor, which the preview hides.
  await scrollThird()
  const editorLine = await topLine()
  expect(editorLine).toBeTruthy()

  // The preview takes the same size in each font size, keeps its width,
  // and keeps the block at the top.
  await button('Preview').click()
  await expect(
    controls.getByRole('button', { name: 'Reset zoom, 20px' }),
  ).toBeVisible()
  const heading = region.getByRole('heading', { level: 1 })
  expect(await heading.evaluate((h1) => getComputedStyle(h1).fontSize)).toBe(
    '35px',
  )
  expect(
    await region.evaluate(
      (preview) => preview.scrollWidth - preview.clientWidth,
    ),
  ).toBeLessThanOrEqual(0)
  const table = region.getByRole('table')
  await table.evaluate((element) => element.scrollIntoView({ block: 'start' }))
  const offset = () =>
    table.evaluate(
      (element) =>
        element.getBoundingClientRect().top -
        element.closest('[role=region]')!.getBoundingClientRect().top,
    )
  const before = await offset()
  await controls.getByRole('button', { name: 'Zoom out' }).click()
  await expect(
    controls.getByRole('button', { name: 'Reset zoom, 19px' }),
  ).toBeVisible()
  expect(Math.abs((await offset()) - before)).toBeLessThanOrEqual(2)
  await button('Edit').click()
  await expect.poll(() => font('fontSize')).toBe('19px')
  await settled()
  expect(await topLine()).toBe(editorLine)

  // More options closes on Back and on Escape, and Back then leaves the file.
  await more.click()
  await expect(more).toHaveAttribute('aria-expanded', 'true')
  await page.evaluate(() => window.phoneLink!.back())
  await expect(more).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('heading', { name: 'README.md' })).toBeVisible()
  await more.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await expect(button('Text size')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(more).toHaveAttribute('aria-expanded', 'false')
  await expect(more).toBeFocused()
  // Tab out of the list closes it, and Text size shows its state.
  await page.keyboard.press('Enter')
  await expect(button('Text size')).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await expect(more).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Tab')
  await expect(more).toHaveAttribute('aria-expanded', 'false')

  // After a restart, the diff takes the saved size, and Reset removes it.
  await page.goto(files)
  await page.getByRole('button', { name: 'Changes' }).click()
  await page
    .getByRole('button', { name: 'job-queue.ts src , modified' })
    .click()
  await expect(
    page.getByRole('textbox', { name: 'Changes of job-queue.ts' }),
  ).toBeVisible()
  expect(await font('fontSize')).toBe('19px')
  // The line at the top stays at the top, also when the diff has the focus.
  await page.getByRole('textbox', { name: 'Changes of job-queue.ts' }).focus()
  await scrollThird()
  const line = await topLine()
  expect(line).toBeTruthy()
  await button('Text size').click()
  await button('Zoom in').click()
  await expect.poll(() => font('fontSize')).toBe('20px')
  await settled()
  expect(await topLine()).toBe(line)
  await expect(
    page.getByRole('textbox', { name: 'Changes of job-queue.ts' }),
  ).toBeFocused()
  await button('Reset zoom, 20px').click()
  await expect.poll(() => font('fontSize')).toBe('16px')
  await settled()
  expect(await topLine()).toBe(line)
  expect(await saved()).toBeNull()
})

// Under the width of a common phone, Preview and Edit move into More options,
// so that the name of the file and its state stay readable.
test('under 360 px the editor keeps Preview in More options and shows the whole name', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto(files)
  await page.getByText('README.md', { exact: true }).click()
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const editor = page.getByRole('textbox', { name: 'README.md' })
  await editor.focus()
  await page.keyboard.insertText('draft ')
  const bar = page.locator('header')
  await expect(bar.getByRole('button')).toHaveCount(3)
  await expect(button('Preview')).toHaveCount(0)
  for (const text of [
    bar.getByRole('heading', { level: 1 }),
    bar.getByText('Unsaved changes'),
  ]) {
    await expect(text).toBeVisible()
    expect(
      await text.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true)
  }
  const more = button('More options')
  const list = page.getByRole('group', { name: 'More options' })
  await more.click()
  await expect(list.getByRole('button')).toHaveText([
    'Preview',
    'Text size',
    'Discard changes',
  ])
  await button('Preview').click()
  const region = page.getByRole('region', { name: 'Markdown preview' })
  // The preview shows the draft.
  await expect(region).toContainText('draft # Atlas API')
  await more.click()
  await expect(list.getByRole('button').first()).toHaveText('Edit')
  // At the width of a common phone, Preview and Edit come back to the top bar.
  await page.setViewportSize({ width: 360, height: 640 })
  await expect(bar.getByRole('button', { name: 'Edit' })).toBeVisible()
})

test.describe('Android Markdown', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('a preview keeps the draft and follows a link inside the same worktree', async ({
    page,
  }) => {
    await page.goto(markdown)
    const toggle = (name: string) =>
      page.getByRole('button', { name, exact: true })
    const region = page.getByRole('region', { name: 'Markdown preview' })
    await expect(
      region.getByRole('heading', { name: 'Atlas API' }),
    ).toBeVisible()
    await expect(toggle('Edit')).toHaveCSS('height', '48px')
    await toggle('Edit').click()
    const editor = page.getByRole('textbox', { name: 'README.md' })
    await editor.focus()
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('End')
    await page.keyboard.insertText(' draft')
    await expect(toggle('Preview')).toHaveCSS('width', '48px')
    await toggle('Preview').click()
    await expect(
      region.getByRole('heading', { name: 'Atlas API draft' }),
    ).toBeVisible()
    await toggle('Edit').click()
    await expect(editor).toContainText('Atlas API draft')
    await expect(toggle('Save')).toBeEnabled()
    await toggle('Preview').click()
    await region.getByRole('link', { name: 'Job queue' }).click()
    await expect(
      page.getByRole('textbox', { name: 'job-queue.ts' }),
    ).toBeVisible()
    await expect(toggle('Preview')).toHaveCount(0)
    await toggle('Back').click()
    await toggle('Back').click()
    await page
      .getByRole('button', { name: /README.md Draft/ })
      .first()
      .click()
    await expect(editor).toContainText('Atlas API draft')
    expect(await page.evaluate(() => window.phoneLink!.openedLinks)).toEqual([])
  })

  test('a link shows a folder, and tells why it opens nothing else', async ({
    page,
  }) => {
    await page.goto(markdown)
    const toggle = (name: string) =>
      page.getByRole('button', { name, exact: true })
    const region = page.getByRole('region', { name: 'Markdown preview' })
    await toggle('Edit').click()
    await page.getByRole('textbox', { name: 'README.md' }).focus()
    await page.keyboard.press('Control+Home')
    await page.keyboard.insertText(
      '[Gone](src/gone.ts) [Away](../../notes.md) [Sources](./src/)\n\n',
    )
    await toggle('Preview').click()
    await region.getByRole('link', { name: 'Gone' }).click()
    await expect(page.getByText('src/gone.ts does not exist.')).toBeVisible()
    await region.getByRole('link', { name: 'Away' }).click()
    await expect(
      page.getByText('../../notes.md is not in an open folder'),
    ).toBeVisible()
    await region.getByRole('link', { name: 'Sources' }).click()
    await expect(
      page.getByRole('button', { name: /^worker\.ts/ }),
    ).toBeVisible()
  })

  test('a formula tells its error as text and has touch targets', async ({
    page,
  }) => {
    await page.goto(markdown)
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    const editor = page.getByRole('textbox', { name: 'README.md' })
    await editor.focus()
    await page.keyboard.press('Control+Home')
    await page.keyboard.insertText(
      'A wrong $\\frac{a$ in a line.\n\n$$\\frac{a}{b}$$\n\n',
    )
    await page.getByRole('button', { name: 'Preview', exact: true }).click()
    const region = page.getByRole('region', { name: 'Markdown preview' })
    await expect(region.getByRole('alert')).toContainText("expected '}'")
    await expect(region.getByRole('alert')).toBeVisible()
    const block = region.getByRole('group', { name: 'Formula' })
    await expect(block.locator('math')).toBeVisible()
    await block.locator('[tabindex="0"]').first().focus()
    for (const name of ['Show source', 'Copy source']) {
      const button = block.getByRole('button', { name })
      await expect(button).toHaveCSS('width', '48px')
      await expect(button).toHaveCSS('height', '48px')
    }
    await block.getByRole('button', { name: 'Show source' }).click()
    await expect(block.locator('code')).toBeVisible()
  })

  test('a diagram opens in a sheet with touch targets, which Back closes', async ({
    page,
  }) => {
    await page.goto(markdown)
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    const editor = page.getByRole('textbox', { name: 'README.md' })
    await editor.focus()
    await page.keyboard.press('Control+Home')
    await page.keyboard.insertText(
      '```mermaid\nflowchart LR\n  accTitle: Two boxes\n  A --> B\n```\n\n',
    )
    await page.getByRole('button', { name: 'Preview', exact: true }).click()
    const block = page.getByRole('group', { name: 'Diagram' })
    await expect(block.getByRole('img', { name: 'Two boxes' })).toBeVisible()
    await block.locator('[tabindex="0"]').first().focus()
    const open = block.getByRole('button', { name: 'Open larger' })
    await open.click()
    const sheet = page.getByRole('dialog', { name: 'Two boxes' })
    await expect(sheet.getByRole('img', { name: 'Two boxes' })).toBeVisible()
    // A sheet can still move in its place.
    await expect
      .poll(() => sheet.boundingBox())
      .toEqual({ x: 0, y: 0, width: 390, height: 844 })
    for (const name of ['Zoom in', 'Fit to view', 'Close']) {
      const target = (await sheet.getByRole('button', { name }).boundingBox())!
      expect(target.width, name).toBeGreaterThanOrEqual(48)
      expect(target.height, name).toBeGreaterThanOrEqual(48)
    }
    await sheet.getByRole('button', { name: 'Zoom in' }).click()
    await page.evaluate(() => window.phoneLink!.back())
    await expect(sheet).toHaveCount(0)
    await expect(block.getByRole('img', { name: 'Two boxes' })).toBeVisible()
  })

  test('a heading scrolls only the preview and images make no request', async ({
    page,
  }) => {
    const requests: string[] = []
    page.on('request', (request) => {
      if (/queue\.png|images\.example\.org/.test(request.url()))
        requests.push(request.url())
    })
    await page.goto(markdown)
    const region = page.getByRole('region', { name: 'Markdown preview' })
    await expect(region.getByText('Queue diagram')).toBeVisible()
    await expect(region.locator('img')).toHaveCount(0)
    await expect(region.getByText('images.example.org')).toBeVisible()
    await expect(
      region.getByRole('button', { name: /Load remote/ }),
    ).toHaveCount(0)
    for (const block of [
      region.locator('pre'),
      region.locator('table').locator('..'),
    ]) {
      expect(
        await block.evaluate(
          (el) =>
            el.scrollWidth > el.clientWidth &&
            getComputedStyle(el).overflowX === 'auto',
        ),
      ).toBe(true)
    }
    expect(await region.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(
      390,
    )
    const before = page.url()
    await region.getByRole('link', { name: 'Queue settings' }).click()
    const destination = region.getByRole('heading', { name: 'Queue settings' })
    await expect(destination).toBeFocused()
    await expect(destination).toBeInViewport()
    expect(await region.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    expect(page.url()).toBe(before)
    expect(requests).toEqual([])
  })

  test('the link sheet overlays the preview and only Open link sends the displayed URL', async ({
    page,
  }) => {
    await page.goto(markdown)
    const link = page.getByRole('link', { name: 'Documentation' })
    const sheet = page.getByRole('dialog')
    const url = 'https://docs.example.org:8443/api?q=jobs#queue'
    await expect(link).toBeVisible()
    // Older Android WebViews have the URL constructor but no static parsers.
    await page.evaluate(() => {
      Reflect.deleteProperty(URL, 'parse')
      Reflect.deleteProperty(URL, 'canParse')
    })
    const before = await link.boundingBox()
    await link.click()
    await expect(sheet.getByRole('heading')).toContainText(
      'docs.example.org:8443',
    )
    await expect(sheet.getByText(url, { exact: true })).toBeVisible()
    await sheet.getByRole('button', { name: 'Cancel' }).click()
    await expect(sheet).toHaveCount(0)
    expect(await link.boundingBox()).toEqual(before)
    expect(await page.evaluate(() => window.phoneLink!.openedLinks)).toEqual([])
    await link.click()
    await sheet.getByRole('button', { name: 'Open link' }).click()
    await expect(sheet).toHaveCount(0)
    expect(await page.evaluate(() => window.phoneLink!.openedLinks)).toEqual([
      url,
    ])
  })
})

test('Back cancels a pending file copy', async ({ page }) => {
  await page.goto(files)
  await page.getByRole('button', { name: 'Open a copy of LICENSE' }).click()
  await page.getByRole('button', { name: 'Open copy' }).click()
  await expect(page.getByRole('button', { name: 'Opening…' })).toBeDisabled()
  await page.evaluate(() => window.phoneLink?.back())
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect
    .poll(() => page.evaluate(() => window.phoneLink?.copyCancelled))
    .toBe(true)
  expect(await page.evaluate(() => window.phoneLink?.copies)).toEqual([])
})

test('only an explicit choice opens a copy of a PC file', async ({ page }) => {
  await page.goto(files)
  const select = page.getByRole('button', { name: 'Open a copy of README.md' })
  await select.click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  expect(await page.evaluate(() => window.phoneLink?.copies)).toEqual([])
  await select.click()
  await dialog.getByRole('button', { name: 'Open copy' }).click()
  await expect(dialog).toBeHidden()
  expect(await page.evaluate(() => window.phoneLink?.copies)).toEqual([
    'README.md',
  ])
  await page.getByRole('button', { name: /^src\b/ }).click()
  await page.getByRole('button', { name: 'Open a copy of worker.ts' }).click()
  await expect(dialog.getByRole('alert')).toHaveText(
    'Programs from another computer do not open here.',
  )
  await expect(dialog.getByRole('button', { name: 'Open copy' })).toBeDisabled()
  await page.evaluate(() => window.phoneLink?.back())
  await expect(dialog).toBeHidden()
  expect(await page.evaluate(() => window.phoneLink?.copies)).toEqual([
    'README.md',
  ])
})

test.describe('Android tablet', () => {
  test.use({ viewport: { width: 960, height: 760 } })

  test('the list and detail keep the same edited document through a fold', async ({
    page,
  }) => {
    await page.goto(files)
    const list = page.getByRole('region', { name: 'Workspace list' })
    const detail = page.getByRole('region', { name: 'Workspace detail' })
    await expect(detail).toContainText('Select a file')
    const row = list.getByRole('button', { name: 'README.md', exact: true })
    await row.focus()
    await page.keyboard.press('ArrowUp')
    await expect(row).not.toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(row).toBeFocused()
    await page.keyboard.press('Enter')
    const editor = detail.getByRole('textbox', { name: 'README.md' })
    await editor.click()
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('End')
    await page.keyboard.insertText(' draft')
    await page.keyboard.press('Shift+Home')
    const text = () => page.evaluate(() => window.getSelection()?.toString())
    await expect.poll(text).toContain('Atlas API draft')
    const current = list.locator('[aria-current="true"]')
    await expect(current).toContainText('Draft')
    const original = await editor.elementHandle()
    for (const width of [839, 390, 840, 1152]) {
      await page.setViewportSize({ width, height: 760 })
      await expect(list).toBeVisible({ visible: width >= 840 })
      await expect(editor).toBeVisible()
      expect(await original!.evaluate((node) => node.isConnected)).toBe(true)
      await expect.poll(text).toContain('Atlas API draft')
      await expect(editor).toBeFocused()
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(width)
    }
    await page.keyboard.press('Control+Shift+v')
    const preview = detail.getByRole('region', { name: 'Markdown preview' })
    await expect(preview).toBeFocused()
    await expect(
      preview.getByRole('heading', { name: 'Atlas API draft' }),
    ).toBeVisible()
    await page.keyboard.press('Control+Shift+v')
    await expect(editor).toBeFocused()
    await page.keyboard.press('Control+s')
    await expect(current).not.toContainText('Draft')
    await page.keyboard.press('Control+p')
    await expect(
      list.getByRole('searchbox', { name: 'File name or path' }),
    ).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(row).toBeVisible()
    await row.focus()
    await page.keyboard.press('Control+Shift+g')
    await list
      .getByRole('button', { name: 'job-queue.ts src , modified' })
      .click()
    await expect(
      detail.getByRole('textbox', { name: 'Changes of job-queue.ts' }),
    ).toBeVisible()
    await expect(current).toContainText('job-queue.ts')
  })

  test('the keyboard and the pane width change without reattaching the terminal', async ({
    page,
  }) => {
    await page.goto(files)
    const list = page.getByRole('region', { name: 'Workspace list' })
    await list.getByRole('button', { name: 'Terminal', exact: true }).click()
    await list.locator('button[data-entry]').first().click()
    const keys = page.getByRole('group', { name: 'Terminal keys' })
    const input = page.locator('.xterm-helper-textarea')
    await expect(keys).toBeVisible()
    await expect(list.locator('[aria-current="true"]')).toBeVisible()
    const count = () => page.evaluate(() => window.phoneLink!.attachments)
    await expect.poll(count).toBeGreaterThan(0)
    const before = await count()
    const hardware = (attached: boolean) =>
      page.evaluate((available) => {
        Object.assign(window, { __VV_HARD_KEYBOARD__: available })
        window.dispatchEvent(new Event('vvorkflow-keyboard'))
      }, attached)
    await input.focus()
    await hardware(true)
    await expect(keys).toBeHidden()
    await page.setViewportSize({ width: 620, height: 820 })
    await expect(list).toBeHidden()
    await expect(input).toBeFocused()
    await page.keyboard.press('Control+p')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Alt+x')
    await page.keyboard.press('F1')
    await expect
      .poll(() => page.evaluate(() => window.phoneLink!.inputs.join('')))
      .toBe('\x10\x1b\x1bx\x1bOP')
    await page.setViewportSize({ width: 840, height: 680 })
    await hardware(false)
    await expect(keys).toBeVisible()
    await expect(list).toBeVisible()
    await expect(input).toBeFocused()
    expect(await count()).toBe(before)
    await page.getByRole('button', { name: 'End terminal' }).click()
    await expect(page.getByText('End this terminal on the PC?')).toBeVisible()
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(input).toBeAttached()
  })

  test('a mouse can select and copy the text, and Back closes the menu', async ({
    page,
  }) => {
    await page.goto(files)
    await page.getByRole('button', { name: 'README.md', exact: true }).click()
    const editor = page.getByRole('textbox', { name: 'README.md' })
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (value: string) =>
            Object.assign(window, { copyResult: value }),
        },
      })
    })
    await editor.click()
    await editor.click({ button: 'right' })
    const menu = page.getByRole('menu', { name: 'Text actions' })
    await expect(menu).toBeVisible()
    await page.evaluate(() => window.phoneLink!.back())
    await expect(menu).toBeHidden()
    await expect(editor).toBeVisible()
    await editor.click({ button: 'right' })
    await menu.getByRole('menuitem', { name: 'Select all' }).click()
    await expect(menu).toBeHidden()
    await editor.click({ button: 'right' })
    await menu.getByRole('menuitem', { name: 'Copy' }).click()
    await expect
      .poll(() => page.evaluate('window.copyResult'))
      .toContain('Atlas API')
  })

  test('a pen can select terminal cells while a second contact cannot tap a key', async ({
    page,
    browserName,
  }) => {
    test.skip(
      browserName !== 'chromium',
      'DevTools supplies both input sources in Chromium.',
    )
    await page.goto(terminalStory)
    await expect(page.locator('.xterm-rows')).toContainText('Coverage report')
    const start = await cellOf(page, 'Coverage')
    const end = await cellOf(page, ' report')
    // Start and end inside the first half of each cell.
    const offset = (end.x - start.x) / ('Coverage'.length * 4)
    start.x -= offset
    end.x -= offset
    const keys = page.getByRole('group', { name: 'Terminal keys' })
    const enter = keys.getByRole('button', { name: 'Enter', exact: true })
    const button = (await enter.boundingBox())!
    await enter.evaluate((node) => {
      node.addEventListener('click', () =>
        node.setAttribute('data-pressed', 'yes'),
      )
    })
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (value: string) =>
            Object.assign(window, { copyResult: value }),
        },
      })
    })
    const input = await page.context().newCDPSession(page)
    await input.send('Emulation.setTouchEmulationEnabled', {
      enabled: true,
      maxTouchPoints: 2,
    })
    const pen = { pointerType: 'pen' as const, button: 'left' as const }
    const link = await cellOf(page, 'https://ci')
    await input.send('Input.dispatchMouseEvent', {
      ...link,
      pointerType: 'pen',
      type: 'mouseMoved',
    })
    await expect(
      page.locator('.xterm-screen.xterm-cursor-pointer'),
    ).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await input.send('Input.dispatchMouseEvent', {
      ...start,
      ...pen,
      type: 'mousePressed',
      buttons: 1,
      clickCount: 1,
    })
    await input.send('Input.dispatchMouseEvent', {
      ...end,
      ...pen,
      type: 'mouseMoved',
      buttons: 1,
    })
    const tap = async () => {
      await input.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [
          {
            x: button.x + button.width / 2,
            y: button.y + button.height / 2,
            id: 0,
          },
        ],
      })
      await input.send('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: [],
      })
    }
    await tap()
    await input.send('Input.dispatchMouseEvent', {
      ...end,
      ...pen,
      type: 'mouseReleased',
      clickCount: 1,
    })
    await expect(enter).not.toHaveAttribute('data-pressed', 'yes')
    await page.mouse.click(end.x, end.y, { button: 'right' })
    await page.getByRole('menuitem', { name: 'Copy' }).click()
    await expect.poll(() => page.evaluate('window.copyResult')).toBe('Coverage')
    await expect(page.getByRole('menu', { name: 'Text actions' })).toBeHidden()
    await tap()
    await expect(enter).toHaveAttribute('data-pressed', 'yes')
  })

  test('a pen drag selects the source and a barrel button opens the menu', async ({
    page,
    browserName,
  }) => {
    test.skip(
      browserName !== 'chromium',
      'The pen of DevTools is only in Chromium.',
    )
    await page.goto(files)
    await page.getByRole('button', { name: 'README.md', exact: true }).click()
    const line = page.locator('.cm-line').first()
    await expect(line).toContainText('Atlas API')
    const box = (await line.boundingBox())!
    const pen = await page.context().newCDPSession(page)
    const point = {
      x: box.x + 2,
      y: box.y + box.height / 2,
      pointerType: 'pen' as const,
    }
    await pen.send('Input.dispatchMouseEvent', {
      ...point,
      type: 'mousePressed',
      button: 'left',
      buttons: 1,
      clickCount: 1,
    })
    const end = { ...point, x: point.x + 150 }
    await pen.send('Input.dispatchMouseEvent', {
      ...end,
      type: 'mouseMoved',
      button: 'left',
      buttons: 1,
    })
    await pen.send('Input.dispatchMouseEvent', {
      ...end,
      type: 'mouseReleased',
      button: 'left',
      clickCount: 1,
    })
    await expect
      .poll(() => page.evaluate(() => window.getSelection()?.toString()))
      .toContain('Atlas API')
    await pen.send('Input.dispatchMouseEvent', {
      ...end,
      type: 'mousePressed',
      button: 'right',
      buttons: 2,
      clickCount: 1,
    })
    await pen.send('Input.dispatchMouseEvent', {
      ...end,
      type: 'mouseReleased',
      button: 'right',
      clickCount: 1,
    })
    await expect(page.getByRole('menuitem', { name: 'Copy' })).toBeEnabled()
  })
})
