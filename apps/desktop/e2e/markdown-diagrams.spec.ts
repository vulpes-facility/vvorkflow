import { expect, test, type Page } from '@playwright/test'
import { diagramSources, fence, refusedDiagrams } from '../fixtures/diagrams.js'

const id = (name: string) => `screens-markdownpreview--${name}`
const story = (name: string) =>
  `/iframe.html?id=${id(name)}&viewMode=story&globals=a11y.manual:!true`

/** Gives the story new args, as the host of the preview would. */
const update = (page: Page, name: string, args: Record<string, unknown>) =>
  page.evaluate(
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
    { storyId: id(name), args },
  )

const preview = (page: Page) =>
  page.getByRole('region', { name: 'Markdown preview' })
const diagram = (page: Page) => page.getByRole('group', { name: 'Diagram' })

test.describe('a picture of the worker', () => {
  test('opens larger with zoom, and gives the focus back', async ({ page }) => {
    await page.goto(story('diagram-markup'))
    const image = diagram(page).getByRole('img', { name: 'Two boxes' })
    await expect(image).toBeVisible()
    // The picture shrinks to the width of the document.
    const box = (await image.boundingBox())!
    expect(box.width / box.height).toBeCloseTo(2, 1)
    expect(box.height).toBeLessThanOrEqual(720)
    const open = page.getByRole('button', { name: 'Open larger' })
    await diagram(page).hover()
    await open.focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Two boxes' })
    const large = dialog.getByRole('img', { name: 'Two boxes' })
    await expect(dialog.getByText('2000 × 1000')).toBeVisible()
    await dialog.getByRole('button', { name: 'Actual size' }).click()
    expect((await large.boundingBox())!.width).toBe(2000)
    // A drawing has no pixels to look at, so its scale ends at four.
    for (let step = 0; step < 6; step += 1) await page.keyboard.press('+')
    expect((await large.boundingBox())!.width).toBe(8000)
    await expect(dialog.getByText('400%')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(open).toBeFocused()
  })

  for (const [name, markup] of [
    [
      'a script',
      '<svg viewBox="0 0 9 9"><script>globalThis.owned = true</script></svg>',
    ],
    [
      'HTML',
      '<svg viewBox="0 0 9 9"><foreignObject><img src="/hit" onerror="globalThis.owned = true"/></foreignObject></svg>',
    ],
    ['an image', '<svg viewBox="0 0 9 9"><image href="/hit"/></svg>'],
    ['no SVG', '<img src="/hit" onerror="globalThis.owned = true">'],
    [
      'a text that is no tree',
      '<svg viewBox="0 0 9 9"><text>&nosuch;</text></svg>',
    ],
  ] as const)
    test(`${name} shows the source and no element`, async ({ page }) => {
      const hits: string[] = []
      page.on('request', (request) => hits.push(request.url()))
      await page.goto(story('diagram-markup'))
      await expect(diagram(page).getByRole('img')).toBeVisible()
      await update(page, 'diagram-markup', { markup })
      await expect(page.getByRole('alert')).toHaveText(
        'The picture has a part that the preview does not show.',
      )
      await expect(diagram(page).getByText('flowchart LR')).toBeVisible()
      expect(
        await preview(page)
          .locator('script, img, svg:not(.lucide), image')
          .count(),
      ).toBe(0)
      expect(await page.evaluate('globalThis.owned')).toBeUndefined()
      expect(hits.filter((url) => /hit/.test(url))).toEqual([])
    })
})

/** The text of the picture of a diagram. */
const drawn = async (page: Page, index = 0) => {
  const url = await diagram(page).nth(index).locator('img').getAttribute('src')
  expect(url).toMatch(/^data:image\/svg\+xml,/)
  return decodeURIComponent(url!.replace('data:image/svg+xml,', ''))
}

/** Opens a document in the place of the one of the story. */
async function open(page: Page, text: string) {
  await page.goto(story('document'))
  await expect(
    page.getByRole('heading', { name: 'Release notes' }),
  ).toBeVisible()
  await update(page, 'document', { text })
}

const blockWorker = (page: Page) =>
  page.workers().find((worker) => worker.url().includes('block-worker'))

test('DOT shares the preview with Mermaid and math and keeps other fences as code', async ({
  page,
}) => {
  const source = [
    'digraph Build {',
    '  graph [rankdir=LR, label="Release & updates"]',
    '  edit [shape=box, label="소스 편집"]',
    '  edit -> test -> publish',
    '  publish -> publish [label="Update"]',
    '}',
  ].join('\n')
  await open(
    page,
    [
      `~~~DOT\n${source}\n~~~`,
      fence('flowchart LR\n A --> B'),
      '$$x+2$$',
      '~~~plantuml\nAlice -> Bob\n~~~',
      '~~~dot\n~~~',
    ].join('\n\n'),
  )
  await expect(diagram(page)).toHaveCount(2)
  const dot = diagram(page).first()
  const name = 'Release & updates'
  const image = dot.getByRole('img', { name })
  await expect(image).toBeVisible()
  await expect(diagram(page).last().getByRole('img')).toBeVisible()
  await expect(preview(page).locator('math')).toHaveCount(1)
  await expect(preview(page).locator('pre code')).toHaveText([
    'Alice -> Bob',
    '',
  ])
  const picture = await drawn(page)
  expect(picture).toContain('>소스 편집<')
  expect(picture).toContain('>Update<')
  await dot.hover()
  const openLarger = dot.getByRole('button', { name: 'Open larger' })
  await openLarger.click()
  const dialog = page.getByRole('dialog', { name })
  await expect(dialog.getByRole('img', { name })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await dot.hover()
  await dot.getByRole('button', { name: 'Show source' }).click()
  expect(await dot.locator('code').textContent()).toBe(source)
})

test('a DOT refusal preserves the source and a later graph still draws', async ({
  page,
}) => {
  const source = 'graph { ' + 'a -- b;'.repeat(129) + ' }'
  const requests: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('dot-images.test')) requests.push(request.url())
  })
  await open(
    page,
    [
      `~~~dot\n${source}\n~~~`,
      '~~~dot\ngraph { a [image="https://dot-images.test/a.png"] }\n~~~',
      '~~~dot\ngraph Local { a -- b [URL="https://dot-images.test/"] }\n~~~',
    ].join('\n\n'),
  )
  const first = diagram(page).first()
  await expect(first.getByRole('alert')).toContainText('too large')
  expect(await first.locator('code').textContent()).toBe(source)
  await expect(diagram(page).nth(1).getByRole('alert')).toContainText(
    'does not load images',
  )
  await expect(diagram(page).getByRole('img', { name: 'Local' })).toBeVisible()
  expect(await drawn(page, 2)).not.toContain('dot-images.test')
  expect(requests).toEqual([])
})

test('a document shows its diagrams, and tells why a source has no picture', async ({
  page,
}) => {
  await page.goto(story('diagrams'))
  await expect(diagram(page)).toHaveCount(6)
  await expect(
    diagram(page).getByRole('img', { name: 'The way of a request' }),
  ).toBeVisible()
  await diagram(page).last().scrollIntoViewIfNeeded()
  await expect(page.getByRole('alert')).toHaveText([
    'The preview does not draw the type venn.',
    /^Line 2: /,
  ])
})

test('each type that the preview draws has a picture with its text', async ({
  page,
}) => {
  test.slow()
  const all = Object.entries(diagramSources)
  await open(page, all.map(([, source]) => fence(source)).join('\n\n'))
  await expect(diagram(page)).toHaveCount(all.length)
  for (const [index, [name]] of all.entries()) {
    await diagram(page).nth(index).scrollIntoViewIfNeeded()
    const image = diagram(page).nth(index).locator('img')
    await expect(image, name).toBeVisible()
    await expect
      .poll(() =>
        image.evaluate(
          (element: HTMLImageElement) =>
            element.complete && element.naturalWidth > 0,
        ),
      )
      .toBe(true)
    const picture = await drawn(page, index)
    expect(picture, name).toContain('<text')
    expect(picture, name).not.toMatch(/<(script|style|a|use|image|foreignO)\b/)
  }
  await expect(page.getByRole('alert')).toHaveCount(0)
})

for (const [source, reason] of refusedDiagrams)
  test(`the preview tells "${reason}"`, async ({ page }) => {
    await open(page, fence(source))
    await expect(page.getByRole('alert')).toContainText(reason)
    await expect(diagram(page).locator('img')).toHaveCount(0)
    await expect(diagram(page).locator('code')).toBeVisible()
  })

test('a diagram sets no theme, no limit, no font, no link and no style', async ({
  page,
}) => {
  const hits: string[] = []
  page.on('request', (request) => hits.push(request.url()))
  const plain = 'flowchart LR\n  A[One] --> B[Two]'
  await open(page, fence(plain))
  await expect(diagram(page).locator('img')).toBeVisible()
  const expected = await drawn(page)
  for (const source of [
    `%%{init: {"theme": "forest", "look": "handDrawn", "layout": "elk", "fontFamily": "Zapf", "themeVariables": {"primaryColor": "#ff0000"}, "themeCSS": "* { fill: red }"}}%%\n${plain}`,
    `---\nconfig:\n  theme: forest\n  securityLevel: loose\n  fontFamily: "Zapf"\n---\n${plain}`,
    `%% a comment that the picture hides\n${plain}`,
    `${plain}\n  click A href "https://example.com/hit" _blank\n  click B call owned()`,
  ]) {
    await update(page, 'document', { text: `${fence(source)}\n\nNew` })
    await expect(page.getByText('New')).toBeVisible()
    // The link of a node leaves a group with nothing else.
    await expect
      .poll(async () => (await drawn(page)).replaceAll(/<\/?g>/g, ''))
      .toBe(expected.replaceAll(/<\/?g>/g, ''))
    await expect(diagram(page).locator('code')).toHaveCount(0)
    await update(page, 'document', { text: 'Nothing' })
    await expect(diagram(page)).toHaveCount(0)
  }
  expect(hits.filter((url) => /hit|example\.com/.test(url))).toEqual([])
})

test('a document with no diagram loads nothing for them, and a diagram only the code of its type', async ({
  page,
}) => {
  const loaded: string[] = []
  page.on('request', (request) => loaded.push(new URL(request.url()).pathname))
  await open(page, 'A text.\n\n```sh\nmermaid --help\n```\n\nThe end.')
  await expect(page.getByText('The end.')).toBeVisible()
  await page.waitForTimeout(300)
  expect(blockWorker(page)).toBeUndefined()
  expect(
    loaded.filter((path) => /block-worker|mermaid|\/dot-/i.test(path)),
  ).toEqual([])
  for (const type of ['Flowchart', 'Sequence', 'Gantt']) {
    const before = loaded.length
    const text = `${type}\n\n${fence(diagramSources[type]!)}`
    await update(page, 'document', { text })
    await expect(page.getByText(type, { exact: true })).toBeVisible()
    await expect(diagram(page).locator('img')).toBeVisible()
    await expect.poll(() => loaded.length, type).toBeGreaterThan(before)
  }
  expect(loaded.some((path) => path.includes('/dot-'))).toBe(false)
  await update(page, 'document', { text: '~~~dot\ngraph Plan { a -- b }\n~~~' })
  await expect(diagram(page).getByRole('img', { name: 'Plan' })).toBeVisible()
  expect(loaded.some((path) => path.includes('/dot-'))).toBe(true)
})

test('the last diagram stays in its place while the user types', async ({
  page,
}) => {
  const text = (source: string) => `Before\n\n${fence(source)}\n\nAfter`
  await open(page, text('flowchart LR\n  A --> B'))
  await expect(diagram(page).locator('img')).toBeVisible()
  const first = await drawn(page)
  const after = page.getByText('After')
  const place = await after.boundingBox()
  await update(page, 'document', { text: text('flowchart LR\n  A --') })
  await expect(page.getByRole('alert')).toBeVisible()
  expect(await drawn(page)).toBe(first)
  expect(await after.boundingBox()).toEqual(place)
  await update(page, 'document', { text: text('flowchart LR\n  A --> C') })
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect.poll(() => drawn(page)).toContain('>C<')
})

test('a document draws very large diagrams up to its limit, and a scroll draws none again', async ({
  page,
}) => {
  // Counts the jobs of the worker.
  await page.addInitScript(() => {
    const target = globalThis as unknown as { jobs: number }
    target.jobs = 0
    const post = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (message: { kind?: string }) {
      if (message.kind === 'mermaid' || message.kind === 'dot') target.jobs += 1
      post.call(this, message)
    }
  })
  const jobs = () => page.evaluate('globalThis.jobs')
  const chain = (name: string) =>
    Array.from(
      { length: 340 },
      (_, index) => `  a${index}[${name}] --> a${index + 1}`,
    ).join('\n')
  const blocks = Array.from({ length: 24 }, (_, index) =>
    fence(`flowchart LR\n${chain(`n${index + 10}`)}`),
  )
  // A DOT graph after a full document shares the same budget.
  const last = 'digraph End { a -> b }'
  blocks.push(`~~~dot\n${last}\n~~~`)
  await open(page, blocks.join('\n\n'))
  const refused = page.getByText(
    'The diagrams of the document are too large together.',
  )
  await expect(refused).not.toHaveCount(0)
  const shown = await diagram(page).locator('img').count()
  expect(shown).toBeGreaterThan(1)
  expect(shown).toBeLessThan(8)
  // Each other diagram shows its source with the reason.
  await expect(refused).toHaveCount(blocks.length - shown)
  await expect(diagram(page).locator('pre')).toHaveCount(blocks.length - shown)
  await expect(diagram(page).last().locator('code')).toHaveText(last)
  const before = await jobs()
  const { bottom } = await preview(page).evaluate(async (region) => {
    const step = region.clientHeight / 2
    const wait = () => new Promise((done) => setTimeout(done, 30))
    let bottom = 0
    for (const way of [step, -step])
      for (let top = -1; top !== region.scrollTop; await wait()) {
        top = region.scrollTop
        region.scrollTop += way
        bottom = Math.max(bottom, top)
      }
    return { bottom }
  })
  expect(bottom).toBeGreaterThan(5_000)
  expect(await jobs()).toBe(before)
  await expect(diagram(page).locator('img')).toHaveCount(shown)
})

test('a long source keeps its blank lines and both scroll ranges on focus', async ({
  page,
}) => {
  const source = [
    'requirementDiagram',
    ...Array.from({ length: 1020 }, (_, i) => `element e${i} {\n type: s\n}\n`),
    '%% ' + 'long line '.repeat(100),
  ].join('\n')
  await open(page, fence(source))
  const group = diagram(page)
  await expect(group.getByRole('alert')).toContainText('too large')
  const code = group.locator('code')
  expect(await code.textContent()).toBe(source)
  const box = group.locator('[tabindex="0"]').first()
  const height = await box.evaluate((node) => node.scrollHeight)
  const width = await box.evaluate((node) => node.scrollWidth)
  await box.focus()
  await page.keyboard.press('End')
  await expect
    .poll(() =>
      box.evaluate((node) =>
        Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop),
      ),
    )
    .toBeLessThan(2)
  expect(await box.evaluate((node) => node.scrollHeight)).toBe(height)
  expect(await box.evaluate((node) => node.scrollWidth)).toBe(width)
  expect(
    await box.evaluate((node) => node.scrollWidth > node.clientWidth),
  ).toBe(true)
  await box.hover()
  await page.mouse.wheel(width, 0)
  await expect
    .poll(() =>
      box.evaluate((node) =>
        Math.abs(node.scrollWidth - node.clientWidth - node.scrollLeft),
      ),
    )
    .toBeLessThan(2)
  expect(
    await code.evaluate((node) => {
      const selection = window.getSelection()!
      selection.selectAllChildren(node)
      return selection.toString() === node.textContent
    }),
  ).toBe(true)
})

test('a long refusal keeps the source and the next diagram can draw', async ({
  page,
}) => {
  const source = [
    'requirementDiagram',
    ...Array.from({ length: 1001 }, (_, i) => `element e${i} {\n type: s\n}`),
  ].join('\n')
  const good = fence('flowchart LR\n A --> B')
  const middle = 'The next picture.\n\n'.repeat(300)
  await open(page, [fence(source), fence(source), middle, good].join('\n\n'))
  const first = diagram(page).first()
  await expect(first.getByRole('alert')).toContainText('too large')
  await expect(first.locator('code')).toHaveText(source)
  const box = first.locator('[tabindex="0"]').first()
  await box.focus()
  // End can stop half a pixel past the last position sampled during the scroll.
  const scroll = await box.evaluateHandle((node) => {
    const end = { top: 0 }
    node.addEventListener(
      'scrollend',
      () => {
        end.top = node.scrollTop
      },
      { once: true },
    )
    return end
  })
  await page.keyboard.press('End')
  const endPosition = async () => (await scroll.jsonValue()).top
  await expect.poll(endPosition).toBeGreaterThan(0)
  const position = await endPosition()
  const bottom = await box.evaluate(
    (node) => node.scrollHeight - node.clientHeight,
  )
  expect(Math.abs(bottom - position)).toBeLessThan(2)
  await preview(page).focus()
  const next = diagram(page).last()
  await next.scrollIntoViewIfNeeded()
  await expect(next.getByRole('img')).toBeVisible()
  const unread = diagram(page).nth(1).locator('[tabindex="0"]').first()
  await expect(unread).not.toBeInViewport()
  expect(await unread.locator('code').textContent()).toBe(source)
  await first.scrollIntoViewIfNeeded()
  expect(await unread.evaluate((node) => node.scrollTop)).toBe(0)
  await expect.poll(() => box.evaluate((node) => node.scrollTop)).toBe(position)
  await expect(first.locator('code')).toHaveText(source)
  await box.focus()
  await page.keyboard.press('Home')
  await expect.poll(() => box.evaluate((node) => node.scrollTop)).toBe(0)
  // Check the write without replacing a user's clipboard.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          Object.assign(window, { copiedSource: text })
        },
      },
    })
  })
  await first.getByRole('button', { name: 'Copy source' }).click()
  expect(await page.evaluate('window.copiedSource')).toBe(source)
})

test('a change of the theme draws the diagrams again', async ({ page }) => {
  await open(
    page,
    [
      fence('flowchart LR\n  A --> B'),
      '~~~dot\ndigraph Build { edit -> test }\n~~~',
    ].join('\n\n'),
  )
  await expect(diagram(page).locator('img')).toHaveCount(2)
  const dark = [await drawn(page), await drawn(page, 1)]
  await page.evaluate(() => {
    document.documentElement.classList.remove('dark')
  })
  for (const [index, image] of dark.entries())
    await expect.poll(() => drawn(page, index)).not.toBe(image)
})
