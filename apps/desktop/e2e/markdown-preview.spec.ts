import { expect, test, type Page } from '@playwright/test'

const story = (name: string) =>
  `/iframe.html?id=screens-markdownpreview--${name}&viewMode=story&globals=a11y.manual:!true`

/** A 1 by 1 PNG, for the answer of the fake remote host. */
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
)

/** Counts the requests to the fake remote host, by path. The host answers with a PNG. */
async function countRemoteRequests(page: Page) {
  const paths: string[] = []
  await page.route(/remote-images\.test/, (route) => {
    paths.push(new URL(route.request().url()).pathname)
    return route.fulfill({ contentType: 'image/png', body: png })
  })
  return paths
}

/** Gives the story new args, as the host of the preview would. */
async function update(page: Page, name: string, args: Record<string, unknown>) {
  await page.evaluate(
    ({ storyId, args }) => {
      const preview = (
        window as unknown as {
          __STORYBOOK_PREVIEW__: {
            channel: { emit: (event: string, data: unknown) => void }
          }
        }
      ).__STORYBOOK_PREVIEW__
      preview.channel.emit('updateStoryArgs', { storyId, updatedArgs: args })
    },
    { storyId: `screens-markdownpreview--${name}`, args },
  )
}

const region = (page: Page) =>
  page.getByRole('region', { name: 'Markdown preview' })

// A key never waits for a parse: the preview parses each text in a worker,
// and the main thread only renders the tree.
test('the preview parses its text in a worker', async ({ page }) => {
  // An error of the worker, such as a module that needs the DOM, is an error
  // of the page.
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(story('document'))
  await expect(region(page).getByRole('heading').first()).toBeVisible()
  expect(
    page.workers().map((worker) => new URL(worker.url()).pathname),
  ).toContainEqual(expect.stringContaining('markdown-worker'))
  expect(errors).toEqual([])
})

test.describe('security', () => {
  test('a remote image makes no request while remoteImages is false', async ({
    page,
  }) => {
    const requests = await countRemoteRequests(page)
    await page.goto(story('hostile'))
    await region(page).waitFor()
    await page.waitForLoadState('networkidle')
    // The inline, the reference-style, and the protocol-relative image, and
    // the raw <img> of the document: none of them makes a request. Capitals
    // are a remote image too. The forms that only a
    // decode makes remote (a leading space and backslashes), and the form with
    // two readings (`https:name.png`), are blocked.
    await page.waitForTimeout(500)
    expect(requests).toEqual([])
    // Each blocked image is a placeholder with its host.
    await expect(
      region(page).getByRole('img', { name: /remote-images\.test/ }),
    ).toHaveCount(6)
  })

  test('the same images load when remoteImages is true (the counter works)', async ({
    page,
  }) => {
    const requests = await countRemoteRequests(page)
    await page.goto(story('hostile'))
    await region(page).waitFor()
    await update(page, 'hostile', { remoteImages: true })
    // An image under the fold is lazy.
    await region(page).evaluate((element) => element.scrollTo(0, 1e6))
    await expect
      .poll(() => [...new Set(requests)].sort())
      .toEqual([
        '/dragged.png',
        '/inline.png',
        '/raw.png',
        '/reference.png',
        '/relative.png',
        '/upper.png',
      ])
    // The raw <img> is one Markdown image, with one request.
    expect(requests.filter((path) => path === '/raw.png')).toHaveLength(1)
    expect(requests).not.toContain('/same-scheme.png')
    // Forms that only a decode makes remote are blocked, and make no request.
    expect(requests).not.toContain('/space.png')
    expect(requests).not.toContain('/bs.png')
  })

  test('raw HTML, scripts, frames, styles, and event handlers have no effect', async ({
    page,
  }) => {
    const errors: string[] = []
    page.on('dialog', (dialog) => {
      errors.push(dialog.message())
      return dialog.dismiss()
    })
    await countRemoteRequests(page)
    await page.goto(story('hostile'))
    await region(page).waitFor()
    expect(
      await region(page)
        .locator('script, iframe, style, object, embed')
        .count(),
    ).toBe(0)
    expect(
      await page.evaluate(() => 'x' in window && '__pwned' in window),
    ).toBe(false)
    expect(
      await page.evaluate(
        () => (window as never as { __pwned?: string }).__pwned,
      ),
    ).toBeUndefined()
    // The `<style>` of the document did not hide the page.
    await expect(region(page).getByRole('heading', { level: 1 })).toBeVisible()
    // The tags are gone, and they are not shown as text.
    await expect(region(page)).not.toContainText('<script>')
    expect(errors).toEqual([])
  })

  test('an unsafe link is plain text, and an unsafe image never loads', async ({
    page,
  }) => {
    await countRemoteRequests(page)
    await page.goto(story('hostile'))
    await region(page).waitFor()
    // The obfuscated forms of the scheme are plain text too: a tab in the
    // scheme, capitals, and a leading space.
    for (const name of [
      'javascript link',
      'vbscript link',
      'data link',
      'tab link',
      'upper link',
      'space link',
    ]) {
      await expect(region(page).getByRole('link', { name })).toHaveCount(0)
      await expect(region(page)).toContainText(name)
    }
    // Only the two safe links are links.
    await expect(region(page).getByRole('link')).toHaveCount(2)
    expect(
      await page.evaluate(
        () => (window as never as { __pwned?: string }).__pwned,
      ),
    ).toBeUndefined()
    // No element of the preview has a `javascript:` or `data:` URL.
    expect(
      await region(page).evaluate((root) =>
        [...root.querySelectorAll('[href], [src]')]
          .map(
            (element) =>
              element.getAttribute('href') ?? element.getAttribute('src') ?? '',
          )
          .filter((url) => /^\s*(javascript|vbscript|data):/i.test(url)),
      ),
    ).toEqual([])
    // Of these, `https:name.png` has two readings.
    for (const [alt, scheme] of [
      ['data', 'data:'],
      ['script', 'javascript:'],
      ['tab', 'javascript:'],
      ['space', 'https:'],
      ['backslash', 'https:'],
      ['same scheme', 'https:'],
    ])
      await expect(
        region(page).getByRole('img', {
          name: `${alt} (Blocked address: ${scheme})`,
          exact: true,
        }),
      ).toBeVisible()
    // A link with two readings is plain text, as such an image is blocked.
    await update(page, 'hostile', {
      text: [
        '[two readings link](https:name.png)',
        '[password link](https://user:secret@example.com/safe)',
        '[relative remote link](//example.com/safe)',
      ].join('\n\n'),
    })
    await expect(region(page)).toContainText('password link')
    await expect(region(page).getByRole('link')).toHaveText([
      'relative remote link',
    ])
  })

  test('a link has no destination for the browser: no navigation, no popup, no request', async ({
    page,
  }) => {
    const popups: string[] = []
    page.context().on('page', (popup) => popups.push(popup.url()))
    const navigations: string[] = []
    page.on('framenavigated', (frame) => navigations.push(frame.url()))
    const targetRequests: string[] = []
    await page.route(/link-target\.test/, (route) => {
      targetRequests.push(route.request().url())
      return route.fulfill({ contentType: 'text/html', body: 'page' })
    })
    await countRemoteRequests(page)
    await page.goto(story('hostile'))
    await region(page).waitFor()
    const url = page.url()
    const navigationsBefore = navigations.length

    // No element has a destination that the browser can follow.
    expect(await region(page).locator('a[href]').count()).toBe(0)
    expect(
      await region(page).evaluate((root) =>
        [...root.querySelectorAll<HTMLElement>('a, img')].every(
          (element) => element.draggable === false,
        ),
      ),
    ).toBe(true)

    const link = region(page).getByRole('link', { name: 'drag me' })
    await link.scrollIntoViewIfNeeded()
    await link.click()
    await link.click({ modifiers: ['Control'] })
    // macOS can translate Control-click to a context menu.
    const copy = page.getByRole('menuitem', { name: 'Copy link address' })
    const contextClick = await copy.isVisible()
    if (contextClick) {
      await page.keyboard.press('Escape')
      await expect(copy).toBeHidden()
    }
    await link.click({ modifiers: ['Meta'] })
    await link.click({ modifiers: ['Shift'] })
    await link.click({ button: 'middle' })
    await link.focus()
    await page.keyboard.press('Enter')
    // A drag and drop of the link onto the page.
    await link.dragTo(region(page).getByRole('heading', { level: 1 }))
    await link.dragTo(page.locator('body'), { targetPosition: { x: 4, y: 4 } })
    await page.waitForTimeout(300)

    expect(popups).toEqual([])
    expect(page.url()).toBe(url)
    expect(navigations.length).toBe(navigationsBefore)
    expect(targetRequests).toEqual([])
    // Only primary clicks and Enter activate the link. A context click,
    // middle click or drag must not open it.
    expect(
      (
        await page.evaluate(
          () =>
            (globalThis as unknown as { openedLinks?: string[] }).openedLinks,
        )
      )?.filter((opened) => opened.includes('link-target.test')),
    ).toHaveLength(contextClick ? 4 : 5)
  })

  test('a loaded image cannot be dragged out to navigate the window', async ({
    page,
  }) => {
    const popups: string[] = []
    page.context().on('page', (popup) => popups.push(popup.url()))
    const requests = await countRemoteRequests(page)
    await page.goto(story('hostile'))
    await region(page).waitFor()
    await update(page, 'hostile', { remoteImages: true })
    await region(page).evaluate((element) => element.scrollTo(0, 1e6))
    const image = region(page).getByRole('img', { name: 'dragged' })
    await expect(image).toBeVisible()
    await expect
      .poll(() => requests.filter((p) => p === '/dragged.png').length)
      .toBe(1)
    const url = page.url()
    await image.dragTo(region(page).getByRole('heading', { level: 1 }))
    await image.dragTo(page.locator('body'), { targetPosition: { x: 4, y: 4 } })
    await page.waitForTimeout(300)
    expect(popups).toEqual([])
    expect(page.url()).toBe(url)
    // No second request: the window did not open the image.
    expect(requests.filter((p) => p === '/dragged.png')).toHaveLength(1)
  })

  test('a link opens with the keyboard, and the safe link calls onOpenLink', async ({
    page,
  }) => {
    await page.goto(story('hostile'))
    await region(page).waitFor()
    const link = region(page).getByRole('link', { name: 'safe link' })
    // The link is in the tab order.
    await link.focus()
    await expect(link).toBeFocused()
    await page.keyboard.press('Enter')
    expect(
      (
        await page.evaluate(
          () =>
            (globalThis as unknown as { openedLinks?: string[] }).openedLinks,
        )
      )?.includes('https://example.com/safe'),
    ).toBe(true)
  })

  test('a link has a menu to copy its address: right click, Shift+F10, and the Menu key', async ({
    page,
    browserName,
  }) => {
    // The clipboard of WebKit is not readable in Playwright: stub the write.
    if (browserName === 'chromium')
      await page
        .context()
        .grantPermissions(['clipboard-read', 'clipboard-write'])
    else
      await page.addInitScript(() => {
        const copied: string[] = []
        ;(window as never as { copied: string[] }).copied = copied
        Object.defineProperty(navigator, 'clipboard', {
          value: { writeText: async (text: string) => void copied.push(text) },
        })
      })
    await page.goto(story('hostile'))
    await region(page).waitFor()
    const link = region(page).getByRole('link', { name: 'drag me' })
    await link.scrollIntoViewIfNeeded()
    // The destination is not in a native attribute that the browser reads.
    expect(await link.getAttribute('title')).toBeNull()
    expect(await link.getAttribute('href')).toBeNull()
    // The link text can still be selected.
    expect(
      await link.evaluate((element) => {
        const style = getComputedStyle(element)
        return style.userSelect === 'none' || style.webkitUserSelect === 'none'
      }),
    ).toBe(false)

    const copied = () =>
      browserName === 'chromium'
        ? page.evaluate(() => navigator.clipboard.readText())
        : page.evaluate(() =>
            (window as never as { copied: string[] }).copied.at(-1),
          )
    const item = page.getByRole('menuitem', { name: 'Copy link address' })

    for (const open of [
      () => link.click({ button: 'right' }),
      async () => {
        await link.focus()
        await page.keyboard.press('Shift+F10')
      },
      async () => {
        await link.focus()
        await page.keyboard.press('ContextMenu')
      },
    ]) {
      await open()
      await expect(item).toBeVisible()
      await item.click()
      await expect(item).toHaveCount(0)
      expect(await copied()).toBe('https://link-target.test/page')
      // The focus comes back to the link.
      await expect(link).toBeFocused()
      await page.evaluate(() =>
        navigator.clipboard.writeText?.('x').catch(() => {}),
      )
    }
    // The keyboard picks the item too: Enter, and Escape closes the menu.
    // A key before the menu takes the focus goes to the link.
    await link.focus()
    await page.keyboard.press('Shift+F10')
    await expect(item).toBeVisible()
    await expect(page.getByRole('menu')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(item).toHaveCount(0)
    await expect(link).toBeFocused()
  })

  test('two previews on one page do not share an id, and a footnote moves only its own preview', async ({
    page,
  }) => {
    await page.goto(story('two-previews'))
    await region(page).first().waitFor()
    const duplicates = await page.evaluate(() => {
      const seen = new Map<string, number>()
      for (const element of document.querySelectorAll('[id]'))
        seen.set(element.id, (seen.get(element.id) ?? 0) + 1)
      return [...seen].filter(([, count]) => count > 1).map(([id]) => id)
    })
    expect(duplicates).toEqual([])

    const [first, second] = [region(page).nth(0), region(page).nth(1)]
    await first.locator('a[data-footnote-ref]').first().click()
    await expect(first.locator(':focus')).toHaveCount(1)
    expect(await second.locator(':focus').count()).toBe(0)
    expect(await second.evaluate((element) => element.scrollTop)).toBe(0)
    expect(
      await first.evaluate((element) => element.scrollTop),
    ).toBeGreaterThan(0)
    // The note that has the label of the section is its own note.
    await second.locator('a[data-footnote-ref]').nth(1).click()
    await expect(second.locator(':focus')).toHaveCount(1)
    expect(await first.locator(':focus').count()).toBe(0)
    // The reference of a label that looks like an id finds its own note.
    const noteId = await second.locator(':focus').getAttribute('id')
    expect(noteId).toMatch(/fn-user-content-fn-1$/)
  })

  test('an image that failed gets a new try when its URL changes', async ({
    page,
  }) => {
    await page.goto(story('image-url-change'))
    await region(page).waitFor()
    await expect(
      region(page).getByRole('img', {
        name: 'A photo (Cannot be decoded, or larger than 64 MiB: ./photo.jpg)',
      }),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Fix the image' }).click()
    const image = region(page).locator('img')
    await expect(image).toBeVisible()
    await expect
      .poll(() =>
        image.evaluate((element: HTMLImageElement) => element.naturalWidth),
      )
      .toBe(640)
  })
})

test.describe('an image that does not show', () => {
  const place = (page: Page, name: string) =>
    region(page).getByRole('img', { name, exact: true })

  test('tells the reason and the path in its place', async ({ page }) => {
    await page.goto(story('missing-images'))
    for (const name of [
      'Release chart (Not found: docs/charts/release.png)',
      'Read not permitted: docs/charts/private.png',
      'Folder (Cannot be read: docs/charts/folder.png)',
      'Logo (Outside the worktree: ../../../shared/logo.png)',
      'Report (Unsupported image type: docs/report.pdf)',
      'Broken (Cannot be decoded, or larger than 64 MiB: docs/broken.png)',
      'Badge (Remote image not allowed yet: images.example.com)',
      'Inline data (Blocked address: data:)',
    ])
      await expect(place(page, name)).toBeVisible()
    // The reason and the path are text, so nothing needs a pointer.
    await expect(region(page)).toContainText(
      'Not found: docs/charts/release.png',
    )
  })

  test('tells that the document is outside the worktrees', async ({ page }) => {
    await page.goto(story('missing-images'))
    await region(page).waitFor()
    await update(page, 'missing-images', { resolveImage: undefined })
    await expect(
      place(
        page,
        'Report (The document is outside the worktrees: ./report.pdf)',
      ),
    ).toBeVisible()
  })

  test('keeps a long path inside 320 CSS pixels', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto(story('missing-images-320'))
    await region(page).waitFor()
    expect(
      await region(page).evaluate(
        (element) => element.scrollWidth - element.clientWidth,
      ),
    ).toBeLessThanOrEqual(0)
  })

  test('tells that a remote image did not load', async ({ page }) => {
    await page.route(/images\.example\.com/, (route) => route.abort())
    await page.goto(story('missing-images'))
    await region(page).waitFor()
    await update(page, 'missing-images', { remoteImages: true })
    await expect(
      place(page, 'Badge (Remote image did not load: images.example.com)'),
    ).toBeVisible()
  })
})

test.describe('an image of raw HTML', () => {
  const image = (page: Page, name: string) =>
    region(page).getByRole('img', { name, exact: true })
  /** Waits until each image on the screen has its pixels. */
  const loaded = (page: Page) =>
    page.waitForFunction(() =>
      [...document.images].every((image) => image.naturalWidth > 0),
    )
  const boxOf = async (page: Page, name: string) => {
    const { width, height } = (await image(page, name).boundingBox())!
    return { width: Math.round(width), height: Math.round(height) }
  }

  test('has the size of the document, and keeps its proportions', async ({
    page,
  }) => {
    await page.goto(story('raw-images'))
    await region(page).waitFor()
    await region(page).evaluate((element) => element.scrollTo(0, 1e6))
    await loaded(page)
    // The photo has 640 by 400 pixels.
    expect(await boxOf(page, 'Logo')).toEqual({ width: 160, height: 100 })
    expect(await boxOf(page, 'Height')).toEqual({ width: 144, height: 90 })
    expect(await boxOf(page, 'Box')).toEqual({ width: 120, height: 120 })
    const percent = await boxOf(page, 'Percent')
    const line = await region(page)
      .locator('p')
      .first()
      .evaluate((element) => element.clientWidth)
    expect(percent.width).toBe(Math.round(line / 2))
    expect(percent.width / percent.height).toBeCloseTo(1.6, 1)
    await expect(image(page, 'Box')).toHaveCSS('object-fit', 'contain')

    // The link of raw HTML, the comment and the fence give no element.
    await expect(region(page).getByRole('link')).toHaveCount(0)
    await expect(image(page, 'Comment')).toHaveCount(0)
    await expect(image(page, 'Code')).toHaveCount(0)
    await expect(region(page).locator('pre')).toContainText('alt="Code"')
  })

  test('shrinks to a narrow preview, and hides no text', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto(story('raw-images-320'))
    await region(page).waitFor()
    await region(page).evaluate((element) => element.scrollTo(0, 1e6))
    await loaded(page)
    expect(
      await region(page).evaluate(
        (element) => element.scrollWidth - element.clientWidth,
      ),
    ).toBeLessThanOrEqual(0)
    const wide = (await image(page, 'Wide').boundingBox())!
    expect(wide.width / wide.height).toBeCloseTo(4, 1)
    const text = (await region(page)
      .getByText('The line after the wide image.')
      .boundingBox())!
    expect(text.y).toBeGreaterThanOrEqual(wide.y + wide.height)
    // The place of a missing image has the size of its reason.
    const missing = await boxOf(
      page,
      'Missing (Not found: ./media/missing.png)',
    )
    expect(missing.height).toBeLessThan(100)
  })

  test('loads only the image of the color scheme of the page', async ({
    page,
  }) => {
    const requests = await countRemoteRequests(page)
    await page.goto(story('raw-images'))
    await region(page).waitFor()
    await update(page, 'raw-images', {
      remoteImages: true,
      text: '<picture><source media="(prefers-color-scheme: dark)" srcset="https://remote-images.test/dark.png 1x, https://remote-images.test/large.png 2x"><img src="https://remote-images.test/light.png" alt="Logo"></picture>',
    })
    const logo = image(page, 'Logo')
    await expect(logo).toHaveAttribute('src', /dark\.png$/)
    await expect.poll(() => requests).toEqual(['/dark.png'])
    // A new theme of the app shows the other image at once.
    await page.evaluate(() => document.documentElement.classList.remove('dark'))
    await expect(logo).toHaveAttribute('src', /light\.png$/)
    await expect.poll(() => requests).toEqual(['/dark.png', '/light.png'])
  })
})

test('a fence has colors by the file extension of its language', async ({
  page,
}) => {
  await page.goto(story('document'))
  await region(page).waitFor()
  await update(page, 'document', {
    text: [
      '```py\ndef first(): pass\n```',
      '```rs\nfn second() {}\n```',
      '```cs\nclass Third {}\n```',
      '```text\n\\section{fourth}\n```',
    ].join('\n\n'),
  })
  const keyword = region(page).locator('pre .text-syntax-keyword')
  await expect(keyword.filter({ hasText: 'def' })).toBeVisible()
  await expect(keyword.filter({ hasText: 'fn' })).toBeVisible()
  await expect(keyword.filter({ hasText: 'class' })).toBeVisible()
  await expect(region(page).locator('pre').last().locator('span')).toHaveCount(
    0,
  )
})

test.describe('the document', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(story('document'))
    await region(page).waitFor()
    await page.waitForFunction(() =>
      [...document.images].every((image) => image.complete),
    )
  })

  test('draws the GFM elements, and keeps the heading levels', async ({
    page,
  }) => {
    const preview = region(page)
    await expect(
      preview.getByRole('heading', { level: 1, name: 'Release notes' }),
    ).toBeVisible()
    await expect(preview.getByRole('table').first()).toBeVisible()
    await expect(preview.locator('del')).toHaveText('strikethrough')
    await expect(
      preview.getByRole('img', { name: 'Done', exact: true }),
    ).toHaveCount(2)
    await expect(
      preview.getByRole('img', { name: 'Not done', exact: true }),
    ).toHaveCount(1)
    // A task list has no input: the preview is read-only.
    await expect(preview.locator('input')).toHaveCount(0)
    await expect(
      preview.getByRole('link', { name: 'https://example.com/changelog' }),
    ).toBeVisible()
    await expect(preview.getByRole('img', { name: 'A photo' })).toBeVisible()
  })

  test('the text can be selected', async ({ page }) => {
    await region(page).getByText('A short paragraph').first().click({
      clickCount: 3,
    })
    expect(await page.evaluate(() => getSelection()?.toString())).toContain(
      'A short paragraph',
    )
  })

  test('the keyboard scrolls the region', async ({ page }) => {
    await region(page).focus()
    await page.keyboard.press('PageDown')
    await expect
      .poll(() => region(page).evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0)
  })

  test('a footnote moves inside the preview, with the focus, and the URL stays', async ({
    page,
  }) => {
    const url = page.url()
    const reference = region(page).locator('a[data-footnote-ref]').first()
    await reference.scrollIntoViewIfNeeded()
    await region(page).evaluate((element) => (element.scrollTop = 0))
    await reference.click()
    expect(page.url()).toBe(url)
    const note = region(page).locator('li[id$="fn-1"]')
    await expect(note).toBeFocused()
    await expect(note).toBeInViewport()
    expect(
      await region(page).evaluate((element) => element.scrollTop),
    ).toBeGreaterThan(0)

    const back = note.locator('a[data-footnote-backref]')
    await back.click()
    expect(page.url()).toBe(url)
    await expect(
      reference.locator('xpath=ancestor-or-self::*[@id][1]'),
    ).toBeFocused()
  })

  test('a table scrolls inside itself at 320 CSS pixels', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    )
    expect(overflow).toBeLessThanOrEqual(0)
  })
})

test.describe('the remote images control', () => {
  test('allows the images, and the focus stays in the preview', async ({
    page,
  }) => {
    await page.goto(story('remote-blocked'))
    await region(page).waitFor()
    const button = page.getByRole('button', { name: 'Load remote images (3)' })
    await expect(button).toBeVisible()
    await expect(
      region(page).getByRole('img', { name: /images\.example\.com/ }),
    ).toHaveCount(3)
    await button.focus()
    await page.keyboard.press('Enter')
    expect(
      await page.evaluate(
        () => (globalThis as unknown as { allowCalls?: number }).allowCalls,
      ),
    ).toBe(1)
    await expect(region(page)).toBeFocused()
  })

  test('has no control without the handler, or when the images are allowed', async ({
    page,
  }) => {
    await page.goto(story('remote-allowed'))
    await region(page).waitFor()
    await expect(page.getByRole('button')).toHaveCount(0)
    await update(page, 'remote-allowed', {
      remoteImages: false,
      onAllowRemoteImages: undefined,
    })
    await expect(page.getByRole('button')).toHaveCount(0)
  })
})
