import { expect, test, type Page } from '@playwright/test'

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
