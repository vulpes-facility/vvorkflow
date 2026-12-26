import { expect, test, type Page } from '@playwright/test'

declare global {
  interface Window {
    holdBlame?: boolean
    blameRequests?: number
    releaseBlame?: () => void
    contentChanges?: string[]
    stopChanges?: () => void
  }
}

// The line note is information on the screen only. Each test holds the
// blame answer, measures, gives the answer, and measures again.
const story =
  '/iframe.html?id=screens-workbench--source-control&viewMode=story&globals=a11y.manual:!true'

async function open(page: Page, args = '') {
  await page.addInitScript(() => {
    window.holdBlame = true
  })
  await page.goto(story + args)
  await page
    .getByRole('treeitem', { name: /^scratch\.md/ })
    .press(args ? 'Enter' : 'Meta+ArrowDown')
  const editor = page.locator('.cm-content[contenteditable=true]')
  await expect(editor).toContainText('Job queue')
  await expect.poll(() => requests(page)).toBeGreaterThan(0)
  return editor
}

const requests = (page: Page) => page.evaluate(() => window.blameRequests ?? 0)

/** Waits for the blame request that an action causes. */
async function requested(page: Page, action: () => Promise<void>) {
  const count = await requests(page)
  await action()
  await expect.poll(() => requests(page)).toBeGreaterThan(count)
}

async function answer(page: Page) {
  // A cursor move can send its request between the count in requested()
  // and the edit. The edit invalidates that reply and queues another one.
  await expect
    .poll(async () => {
      await page.evaluate(() => window.releaseBlame?.())
      return page.locator('.cm-line-blame').count()
    })
    .toBe(1)
  await expect(page.locator('.cm-line-blame')).toBeVisible()
}

const geometry = (page: Page) =>
  page.evaluate(() => {
    const editor = document.activeElement!.closest('.cm-editor')!
    const box = (element: Element) => {
      const { left, top, height } = element.getBoundingClientRect()
      return [left, top, height]
    }
    const scroller = editor.querySelector('.cm-scroller')!
    return {
      cursor: box(editor.querySelector('.cm-cursor-primary')!),
      lines: [...editor.querySelectorAll('.cm-content > .cm-line')]
        .slice(0, 4)
        .map(box),
      scrollWidth: scroller.scrollWidth,
    }
  })

/** The text of a line of the focused editor. */
const lineText = (page: Page, index: number) =>
  page.evaluate(
    (index) =>
      document
        .activeElement!.closest('.cm-editor')!
        .querySelectorAll('.cm-content > .cm-line')[index]!.textContent,
    index,
  )

/**
 * Gives the held answers until the note shows, and returns the line, from 1,
 * of the main cursor, of the note, and of the active line number.
 */
async function noteLine(page: Page) {
  await answer(page)
  return page.evaluate(() => {
    const editor = document.activeElement!.closest('.cm-editor')!
    const lines = [...editor.querySelectorAll('.cm-content > .cm-line')]
    const lineOf = (selector: string) => {
      const { top, height } = editor
        .querySelector(selector)!
        .getBoundingClientRect()
      const middle = top + height / 2
      return (
        lines.findIndex((line) => {
          const box = line.getBoundingClientRect()
          return middle >= box.top && middle < box.bottom
        }) + 1
      )
    }
    return {
      cursor: lineOf('.cm-cursor-primary'),
      note: lineOf('.cm-line-blame'),
      number: Number(
        editor.querySelector('.cm-lineNumbers .cm-activeLineGutter')!
          .textContent,
      ),
    }
  })
}

/** Moves the main cursor to another line, which takes the note away. */
async function move(page: Page, action: () => Promise<void>) {
  await action()
  await expect(page.locator('.cm-line-blame')).toHaveCount(0)
}

test('the line note follows the line of the main cursor', async ({ page }) => {
  const editor = await open(page)
  const at = (line: number) => ({ cursor: line, note: line, number: line })
  expect(await noteLine(page)).toEqual(at(1))
  await move(page, async () => {
    await editor.press('ArrowDown')
    await editor.press('ArrowDown')
    await editor.press('End')
  })
  expect(await noteLine(page)).toEqual(at(3))
  await move(page, () => page.locator('.cm-content > .cm-line').nth(3).click())
  expect(await noteLine(page)).toEqual(at(4))
  // A selection: the note goes with its head, below and above the anchor.
  await move(page, async () => {
    await editor.press('Shift+ArrowDown')
    await editor.press('Shift+ArrowDown')
  })
  expect(await noteLine(page)).toEqual(at(6))
  await move(page, async () => {
    await editor.press('Shift+ArrowUp')
    await editor.press('Shift+ArrowUp')
    await editor.press('Shift+ArrowUp')
  })
  expect(await noteLine(page)).toEqual(at(3))
})

test('the line note moves neither the cursor nor a line', async ({ page }) => {
  const editor = await open(page)
  // An empty line, reached with ArrowDown.
  await requested(page, () => editor.press('ArrowDown'))
  let before = await geometry(page)
  await answer(page)
  expect(await geometry(page)).toEqual(before)
  // The end of a short line, reached with ArrowLeft.
  await requested(page, () => editor.press('ArrowLeft'))
  before = await geometry(page)
  await answer(page)
  expect(await geometry(page)).toEqual(before)
})

test('the line note never widens the editor and leaves the end of the line to the cursor', async ({
  page,
}) => {
  const editor = await open(page)
  // A click to the right of the note puts the cursor at the end of its line.
  await answer(page)
  const first = (await page.locator('.cm-line-blame').boundingBox())!
  await editor.press('ArrowDown')
  await page.mouse.click(first.x + first.width + 16, first.y + first.height / 2)
  await page.keyboard.insertText('|')
  expect(await lineText(page, 0)).toBe('# Job queue|')
  await editor.press('ArrowDown')
  // Fill the empty line to 120 px from the right edge of the text area, so
  // that the note there is wider than the room that is left.
  const count = await page.evaluate(() => {
    const editor = document.activeElement!.closest('.cm-editor')!
    const content = editor.querySelector('.cm-content')!.getBoundingClientRect()
    const scroller = editor.querySelector('.cm-scroller')!
    const right = scroller.getBoundingClientRect().left + scroller.clientWidth
    const first = editor.querySelector('.cm-content > .cm-line')!
    const range = document.createRange()
    range.selectNodeContents(first)
    const width =
      range.getBoundingClientRect().width / first.textContent!.length
    return Math.floor((right - content.left - 120) / width)
  })
  await requested(page, () => page.keyboard.insertText('x'.repeat(count)))
  const before = await geometry(page)
  await answer(page)
  expect((await geometry(page)).scrollWidth).toBe(before.scrollWidth)
  const note = page.locator('.cm-line-blame')
  const box = (await note.boundingBox())!
  const end = await page.evaluate(() => {
    const line = document
      .activeElement!.closest('.cm-editor')!
      .querySelectorAll('.cm-content > .cm-line')[1]!
    const range = document.createRange()
    range.selectNodeContents(line)
    const { right, top, bottom } = range.getBoundingClientRect()
    return { right, middle: (top + bottom) / 2 }
  })
  expect(box.x).toBeGreaterThan(end.right)
  // A click between the end of the text and the note puts the cursor there.
  await editor.press('Home')
  await page.mouse.click(end.right + 8, end.middle)
  await page.keyboard.insertText('|')
  expect(await lineText(page, 1)).toBe('x'.repeat(count) + '|')
})

for (const when of ['before', 'after'] as const) {
  test(`a note that comes ${when} a composition starts never changes the composed line`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'CDP requires Chromium.')
    const editor = await open(page)
    await editor.press('End')
    if (when === 'before') await answer(page)
    // Record each element that enters or leaves the content. The answer that
    // comes after compositionstart arrives before the IME edits the text.
    await page.evaluate((when) => {
      const content = document.querySelector(
        '.cm-content[contenteditable=true]',
      )!
      const changes: string[] = []
      window.contentChanges = changes
      window.stopChanges = () => observer.disconnect()
      const observer = new MutationObserver((records) => {
        for (const record of records)
          for (const node of [...record.addedNodes, ...record.removedNodes])
            if (node instanceof Element && node.nodeName !== 'BR')
              changes.push(node.className || node.nodeName)
      })
      observer.observe(content, { childList: true, subtree: true })
      if (when === 'after')
        content.addEventListener(
          'compositionstart',
          () => window.releaseBlame?.(),
          {
            once: true,
          },
        )
    }, when)
    const client = await page.context().newCDPSession(page)
    const compose = (text: string) =>
      client.send('Input.imeSetComposition', {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      })
    await compose('ㅎ')
    await page.evaluate(() => window.stopChanges?.())
    expect(await page.evaluate(() => window.contentChanges)).toEqual([])
    await compose('하')
    await client.send('Input.insertText', { text: '한' })
    await expect.poll(() => lineText(page, 0)).toBe('# Job queue한')
  })
}

test('the note opens the line history with a click and from the palette, outside the Tab order', async ({
  page,
}) => {
  const editor = await open(page)
  await answer(page)
  const note = page.locator('.cm-line-blame')
  expect(
    await note.evaluate((element) => (element as HTMLElement).tabIndex),
  ).toBe(-1)
  // The command has no default key, as Ctrl+Shift+B runs a build in VS Code.
  await expect(note).toHaveAttribute('title', /\nShow the line history$/)
  await note.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Line history')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).not.toBeVisible()
  await editor.focus()
  await editor.press('Meta+Shift+p')
  const command = page.getByRole('combobox', { name: 'Command' })
  await command.fill('line history')
  await command.press('Enter')
  await expect(dialog.getByText('Line history')).toBeVisible()
})

/** Dispatches a keydown of AltGr on B in the editor. Returns whether a
 * handler took it as a shortcut. */
const altGraph = (page: Page, shift: boolean) =>
  page.locator('.cm-content').evaluate((content, shift) => {
    const event = new KeyboardEvent('keydown', {
      key: shift ? '}' : '{',
      code: 'KeyB',
      ctrlKey: true,
      altKey: true,
      shiftKey: shift,
      modifierAltGraph: true,
      bubbles: true,
      cancelable: true,
    } as KeyboardEventInit)
    return {
      altGraph: event.getModifierState('AltGraph'),
      taken: !content.dispatchEvent(event),
    }
  }, shift)

for (const platform of ['windows', 'linux'] as const) {
  test(`on ${platform}, AltGr+B stays text, and Ctrl+Shift+B opens no line history`, async ({
    page,
  }) => {
    const editor = await open(page, `&args=platform:${platform}`)
    await answer(page)
    const note = page.locator('.cm-line-blame')
    await expect(note).toHaveAttribute('title', /\nShow the line history$/)
    // AltGr comes as Ctrl+Alt on Windows. It makes a character, so no
    // command and not the editor takes it.
    for (const shift of [false, true])
      expect(await altGraph(page, shift)).toEqual({
        altGraph: true,
        taken: false,
      })
    await editor.press('Control+Shift+b')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })
}
