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
      state?: unknown
      searches: string[]
      watches: string[]
      hold: boolean
      answer: () => void
      statusHeld: string[]
      reply: (worktree: string) => void
      back: () => void
      publish: (answer: string | null) => void
      opened: (string | null)[]
      refusal?: string
    }
  }
}

// The PCs of the Android app (docs/architecture/android.md, "Drafts").
const story =
  '/iframe.html?id=screens-android--computers&viewMode=story&globals=a11y.manual:!true'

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
    name: 'Update available vvorkflow 0.17.0',
  })
  await page.evaluate(() => window.phoneLink!.publish('v0.17.0'))
  await expect(notice).toBeVisible()
  expect(await top()).toBe(before)
  await notice.click()
  expect(await page.evaluate(() => window.phoneLink!.opened)).toEqual([
    'v0.17.0',
  ])

  await page.getByRole('button', { name: 'Dismiss notice' }).click()
  await expect(notice).toHaveCount(0)
  expect(await top()).toBe(before)
  expect(
    await page.evaluate(() =>
      localStorage.getItem('vvorkflow.update-notice.dismissed'),
    ),
  ).toBe('release v0.17.0')
  // The next release shows again after a start of the app.
  await page.reload()
  await expect(studio).toBeVisible()
  await page.evaluate(() => window.phoneLink!.publish('v0.18.0'))
  await expect(
    page.getByRole('button', { name: 'Update available vvorkflow 0.18.0' }),
  ).toBeVisible()
  expect(await top()).toBe(before)

  // The row keeps its height without a notice, so the centered pairing form
  // stays in place too.
  await page.goto(story.replace('--computers', '--pair'))
  const heading = page.getByRole('heading', { name: 'Connect to a PC' })
  await expect(heading).toBeVisible()
  const form = (await heading.boundingBox())?.y
  await page.evaluate(() => window.phoneLink!.publish('v0.19.0'))
  await expect(
    page.getByRole('button', { name: 'Update available vvorkflow 0.19.0' }),
  ).toBeVisible()
  expect((await heading.boundingBox())?.y).toBe(form)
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

  test('a tap on a web address asks before it opens, and other touches open nothing', async ({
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

    // A tap on other text stays as it is.
    const word = await cellOf(page, 'Coverage')
    await page.touchscreen.tap(word.x, word.y)
    // A finger that moves from the address is a scroll, and one that stays
    // is a long press.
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
    await touch('pointerdown', link.x, link.y)
    await touch('pointermove', link.x, link.y + 40)
    await touch('pointerup', link.x, link.y + 40)
    await touch('pointerdown', link.x, link.y)
    await page.waitForTimeout(800)
    await touch('pointerup', link.x, link.y)
    await page.waitForTimeout(300)
    await expect(sheet).toHaveCount(0)
    expect((await record()).presses.slice(0, 2)).toEqual([true, false])

    await page.touchscreen.tap(link.x, link.y)
    await sheet.getByRole('button', { name: 'Open link' }).click()
    await expect(sheet).toHaveCount(0)
    expect(await page.evaluate(() => window.phoneLink!.openedLinks)).toEqual([
      coverage,
    ])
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
  // One change in 70 of 9,900 long lines that repeat: the diff makes one
  // deleted chunk of nearly all of them, which the editor draws out of sight.
  await page
    .getByRole('button', { name: 'ticks.ndjson data , modified' })
    .click()
  await expect(
    page.getByText(
      'This diff has 9,801 removed lines, more than the 2,000 that the phone shows. Open the file on the PC to see its changes.',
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
