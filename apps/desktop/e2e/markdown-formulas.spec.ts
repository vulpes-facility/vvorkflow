import { expect, test, type Page, type Worker } from '@playwright/test'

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

/** Opens the story with a text in the place of its own, and gives the preview. */
async function open(page: Page, text: string) {
  await page.goto(story('formulas'))
  await expect(page.locator('math')).toHaveCount(18)
  await update(page, 'formulas', { text })
  await expect(page.locator('math[alttext="ax^2 + bx + c = 0"]')).toHaveCount(0)
  return page.getByRole('region', { name: 'Markdown preview' })
}

const blockWorker = (page: Page): Worker | undefined =>
  page.workers().find((worker) => worker.url().includes('block-worker'))

test('a document with formulas draws each one, and tells an error in its place', async ({
  page,
}) => {
  await page.goto(story('formulas'))
  const preview = page.getByRole('region', { name: 'Markdown preview' })
  await expect(preview.locator('math')).toHaveCount(18)
  // The source is the text alternative.
  await expect(preview.locator('math').first()).toHaveAttribute(
    'alttext',
    'ax^2 + bx + c = 0',
  )
  await expect(
    preview.getByRole('alert').filter({ hasText: 'notacommand' }),
  ).toBeVisible()
  await expect(
    preview.getByText('\\notacommand{x}', { exact: true }),
  ).toBeVisible()
  await expect(
    preview.getByRole('button', { name: 'Formula error' }),
  ).toBeVisible()
  await expect(preview).toContainText('A price of $5 or $10')
})

test('a document with no formula loads nothing for them', async ({ page }) => {
  const loaded: string[] = []
  page.on('request', (request) => loaded.push(new URL(request.url()).pathname))
  await page.goto(story('document'))
  await expect(
    page.getByRole('heading', { name: 'Release notes' }),
  ).toBeVisible()
  await update(page, 'document', {
    text: 'It costs $5 or $10, and `$HOME` is not $PATH.\n\n```sh\necho $x$\n```\n\nEnd of the prices.',
  })
  await expect(page.getByText('End of the prices.')).toBeVisible()
  await page.waitForTimeout(300)
  expect(
    loaded.filter((path) => /block-worker|math-|katex|stix/i.test(path)),
  ).toEqual([])
  expect(blockWorker(page)).toBeUndefined()
})

test.describe('hostile output of the library', () => {
  const show = async (page: Page, markup: string) => {
    await page.goto(story('formula-markup'))
    await expect(page.locator('math')).toHaveCount(2)
    await update(page, 'formula-markup', { markup })
  }

  for (const [name, inner] of [
    ['a script', '<mi>x</mi><script>globalThis.owned = true</script>'],
    [
      'an image',
      '<mtext><img src="/hit" onerror="globalThis.owned = true"></mtext>',
    ],
    ['a style', '<mi>x</mi><style>body { display: none }</style>'],
    [
      'HTML in an annotation',
      '<annotation-xml encoding="text/html"><iframe src="/hit"></iframe></annotation-xml>',
    ],
    ['HTML in a text', '<mtext><a href="https://example.com">x</a></mtext>'],
    ['an SVG', '<mi>x</mi><svg><use href="#x"/></svg>'],
    ['a tree that is too deep', '<mrow>'.repeat(200) + '<mi>x</mi>'],
  ] as const)
    test(`${name} shows the source and no element`, async ({ page }) => {
      const hits: string[] = []
      page.on('request', (request) => hits.push(request.url()))
      await show(page, `<math>${inner}</math>`)
      const preview = page.getByRole('region', { name: 'Markdown preview' })
      await expect(preview.locator('math')).toHaveCount(0)
      await expect(preview.locator('code')).toHaveCount(2)
      expect(
        await preview.locator('script, img, style, iframe, a, svg use').count(),
      ).toBe(0)
      expect(await page.evaluate('globalThis.owned')).toBeUndefined()
      expect(hits.filter((url) => /hit|example\.com/.test(url))).toEqual([])
    })

  test('an attribute outside the lists goes, and a length has a limit', async ({
    page,
  }) => {
    await show(
      page,
      `<math style="position:fixed" onclick="globalThis.owned = true"><mrow id="root" class="fixed inset-0" style="position:fixed" href="https://example.com" onmouseover="globalThis.owned = true" mathcolor="url(/hit)" mathbackground="red;x"><mspace width="999em" height="-999em"/><mpadded voffset="-5000px" lspace="99em"><mi>y</mi></mpadded><mstyle mathsize="1000%" scriptlevel="-99"><mi>z</mi></mstyle></mrow></math>`,
    )
    // The formula in the line, which has no `display`.
    const attributes = () =>
      page
        .locator('p math')
        .evaluateAll((all) =>
          all.flatMap((math) =>
            [math, ...math.querySelectorAll('*')].flatMap((element) =>
              [...element.attributes].map(
                ({ name, value }) => `${element.localName} ${name}=${value}`,
              ),
            ),
          ),
        )
    await expect
      .poll(attributes)
      .toEqual([
        'math alttext=x',
        'math class=font-math',
        'mspace width=20em',
        'mspace height=-20em',
        'mpadded voffset=-320px',
      ])
    expect(await page.evaluate('globalThis.owned')).toBeUndefined()
  })
})

test('a TeX source sets no link, no attribute and no macro without an end', async ({
  page,
}) => {
  const hits: string[] = []
  page.on('request', (request) => hits.push(request.url()))
  const preview = await open(
    page,
    [
      '# Hostile',
      String.raw`$$\href{https://example.com/a}{x}$$`,
      String.raw`$$\url{https://example.com/b}$$`,
      String.raw`$$\htmlData{owned=1}{x} \htmlClass{fixed}{x} \htmlId{root}{x} \htmlStyle{position: fixed}{x}$$`,
      String.raw`$$\includegraphics{https://example.com/c.png}$$`,
      String.raw`$$\def\a{\a\a}\a$$`,
      String.raw`$$\text{<img src=/hit onerror=alert(1)>}$$`,
      'The end.',
    ].join('\n\n'),
  )
  await expect(preview.getByRole('group', { name: 'Formula' })).toHaveCount(6)
  await expect(
    preview.getByRole('alert').filter({ hasText: 'expand too many times' }),
  ).toBeVisible()
  await expect(preview.locator('math').last()).toContainText('<img src')
  expect(
    await preview
      .locator('math')
      .evaluateAll(
        (all) =>
          all.flatMap((math) => [
            ...math.querySelectorAll('[href], [id], [class], [data-owned], a'),
          ]).length,
      ),
  ).toBe(0)
  await expect(preview.locator('img, a')).toHaveCount(0)
  expect(hits.filter((url) => /hit|example\.com/.test(url))).toEqual([])
})

test('a formula that is too large, and a document with too many of them, show the source', async ({
  page,
}) => {
  const preview = await open(
    page,
    [
      `$$${'x+'.repeat(3_000)}x$$`,
      // Each fraction inside another one takes two times the work.
      `$$${String.raw`\frac{x}{`.repeat(14)}x${'}'.repeat(14)}$$`,
      `$$${String.raw`\sqrt{`.repeat(100)}x${'}'.repeat(100)}$$`,
    ].join('\n\n'),
  )
  const alerts = preview.getByRole('alert')
  await expect(alerts).toHaveText([
    'The formula has more than 5000 characters.',
    'The formula has too many parts.',
    'The formula has too many parts.',
  ])
  await update(page, 'formulas', {
    text: Array.from({ length: 16 }, (_, index) => {
      const row = `${`${index}+x+`.repeat(120)}x`
      return String.raw`$$\begin{gathered}${Array(4).fill(row).join('\\\\')}\end{gathered}$$`
    }).join('\n\n'),
  })
  await expect(
    alerts.filter({ hasText: 'of the document have too many parts' }).first(),
  ).toBeVisible()
  expect(await preview.locator('math').count()).toBeGreaterThan(5)
})

test('the last formula stays in its place while the user types', async ({
  page,
}) => {
  const preview = await open(page, 'Before\n\n$$\\frac{a}{b}$$\n\nAfter')
  const after = preview.getByText('After')
  await expect(preview.locator('math')).toHaveCount(1)
  const place = await after.boundingBox()
  await update(page, 'formulas', { text: 'Before\n\n$$\\frac{a}{b$$\n\nAfter' })
  await expect(preview.getByRole('alert')).toBeVisible()
  await expect(preview.locator('math')).toHaveAttribute(
    'alttext',
    '\\frac{a}{b}',
  )
  expect(await after.boundingBox()).toEqual(place)
  await update(page, 'formulas', {
    text: 'Before\n\n$$\\frac{a}{bc}$$\n\nAfter',
  })
  await expect(preview.locator('math')).toHaveAttribute(
    'alttext',
    '\\frac{a}{bc}',
  )
  await expect(preview.getByRole('alert')).toHaveCount(0)
})

test('the keyboard shows and copies the source of a formula', async ({
  page,
}) => {
  const preview = await open(
    page,
    '$$\n% a hidden note\n\\phantom{hidden} x\n$$',
  )
  const formula = preview.getByRole('group', { name: 'Formula' })
  await expect(formula.locator('math')).toHaveCount(1)
  // The formula itself takes the focus too, to scroll it with the keyboard.
  await formula.locator('[tabindex="0"]').first().focus()
  await page.keyboard.press('Tab')
  const source = formula.getByRole('button', { name: 'Show source' })
  await expect(source).toBeFocused()
  await expect(source).toHaveCSS('opacity', '1')
  await page.keyboard.press('Enter')
  await expect(source).toHaveAttribute('aria-pressed', 'true')
  await expect(formula.locator('code')).toHaveText(
    '% a hidden note\n\\phantom{hidden} x',
  )
  await page.evaluate(() => {
    const target = globalThis as unknown as { copied?: string }
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: (text: string) => {
          target.copied = text
          return Promise.resolve()
        },
      },
    })
  })
  await formula.getByRole('button', { name: 'Copy source' }).click()
  await expect(formula.getByRole('button', { name: 'Copied' })).toBeVisible()
  expect(await page.evaluate('globalThis.copied')).toBe(
    '% a hidden note\n\\phantom{hidden} x',
  )
})

test('a formula that a window ended in waits for the user after the next start', async ({
  page,
}) => {
  const marks = 'vvorkflow.markdown.renders'
  // Keeps each mark, as a window that ends during a render leaves it.
  await page.addInitScript((marks) => {
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (key: string, value: string) {
      set.call(this, key, value)
      if (key !== marks) return
      const seen = new Set<string>(JSON.parse(this.getItem('seen') ?? '[]'))
      for (const mark of JSON.parse(value) as string[]) seen.add(mark)
      set.call(this, 'seen', JSON.stringify([...seen]))
    }
  }, marks)
  const text = 'A line with $b_1$.\n\n$$a_1$$'
  const preview = await open(page, text)
  await expect(preview.locator('math')).toHaveCount(2)
  await page.evaluate(
    (marks) => localStorage.setItem(marks, localStorage.getItem('seen')!),
    marks,
  )

  await page.goto(story('formulas'))
  await expect(page.getByRole('heading', { name: 'Formulas' })).toBeVisible()
  await update(page, 'formulas', { text })
  const again = preview.getByRole('button', { name: 'Draw again' })
  await expect(again).toHaveCount(2)
  await expect(preview.locator('math')).toHaveCount(0)
  await expect(preview.getByRole('alert').last()).toHaveText(
    'The window ended while it was drawn, so it is not drawn again.',
  )
  await again.first().click()
  await expect(preview.locator('math')).toHaveCount(2)
  await expect(again).toHaveCount(0)
})

/**
 * Runs `code` after the block worker in one scope, and gives its first message.
 * A worker of a `blob:` address has the policy of its page, here none.
 */
const inBlockWorker = (page: Page, script: string, code: string) =>
  page.evaluate(
    ([script, code]) =>
      new Promise<unknown>((done) => {
        const text = `import ${JSON.stringify(script)}\n${code}`
        const blob = new Blob([text], { type: 'text/javascript' })
        const worker = new Worker(URL.createObjectURL(blob), { type: 'module' })
        worker.onmessage = ({ data }) => done(data)
        worker.onerror = ({ message }) => done(message)
      }),
    [script, code] as const,
  )

test('the worker of the libraries has no way out', async ({ page }) => {
  await page.goto(story('formulas'))
  await expect(page.locator('math')).toHaveCount(18)
  const script = blockWorker(page)!.url()

  // The first layer is the policy of the script. A worker without it, as
  // after a change of the server, renders nothing.
  expect(
    await page.evaluate(
      async (script) =>
        (await fetch(script)).headers.get('content-security-policy'),
      script,
    ),
  ).toBe("default-src 'none'; script-src 'self'")
  expect(
    await inBlockWorker(
      page,
      script,
      `self.onmessage({ data: { kind: 'math', source: 'x', display: false } })`,
    ),
  ).toEqual({ kind: 'done', answer: { kind: 'problem', reason: 'failed' } })

  // The second layer, here with no policy: the names are gone, and a text
  // cannot become code.
  const names = [
    ...['fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'Request'],
    ...['EventSource', 'WebTransport', 'RTCPeerConnection', 'navigator'],
    ...['importScripts', 'Worker', 'SharedWorker', 'BroadcastChannel'],
    ...['location', 'indexedDB', 'caches', 'cookieStore', 'WebAssembly'],
    ...['Notification', 'FontFace', 'Blob', 'URL', 'MessageChannel'],
    ...['OffscreenCanvas', 'setInterval', 'requestAnimationFrame', 'eval'],
  ]
  const found = await inBlockWorker(
    page,
    script,
    `
    const found = []
    for (const name of ${JSON.stringify(names)}) {
      if (globalThis[name] !== undefined) found.push(name)
      for (let scope = self; scope; scope = Object.getPrototypeOf(scope))
        if (Object.getOwnPropertyDescriptor(scope, name)?.value !== undefined)
          found.push('the prototype has ' + name)
    }
    const ways = {
      Function: () => Function('return 1')(),
      'a function': () => (() => {}).constructor('return 1')(),
      'an async function': () => (async () => {}).constructor('return 1')(),
      'a generator': () => (function* () {}).constructor('yield 1')(),
      'an async generator': () =>
        (async function* () {}).constructor('yield 1')(),
      'a timer': () => setTimeout('1'),
    }
    for (const [name, way] of Object.entries(ways))
      try {
        way()
        found.push('code from a text: ' + name)
      } catch {}
    self.postMessage(found)
    `,
  )
  expect(found).toEqual([])
})
