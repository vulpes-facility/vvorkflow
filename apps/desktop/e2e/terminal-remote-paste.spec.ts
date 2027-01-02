import { expect, test, type Page } from '@playwright/test'

declare global {
  interface Window {
    beforeTerminalImage?: () => Promise<void>
    finishImages: (() => void)[]
    pasteCaption: string
  }
}

const image = "\x1b[200~'/remote/photo.png'\x1b[201~"
const sent = (page: Page) =>
  page.evaluate(() => window.terminalInput?.join('') ?? '')
const release = (page: Page) =>
  page.evaluate(() => window.finishImages.shift()!())
const busy = (page: Page) => page.getByText(/Pasting image… 50%/).first()

async function open(page: Page) {
  await page.goto(
    '/iframe.html?id=screens-workbench--terminal-remote-paste&viewMode=story&globals=a11y.manual:!true',
  )
  const tab = page.getByRole('tab', { name: /Image reader/ }).first()
  await tab.click()
  const input = page.getByRole('textbox', { name: 'Terminal input' })
  await input.focus()
  await page.evaluate(async () => {
    // Exercise both menus without reading the runner's clipboard.
    window.finishImages = []
    window.beforeTerminalImage = () =>
      new Promise<void>((done) => window.finishImages.push(done))
    window.pasteCaption = ''
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        async read() {
          const caption = window.pasteCaption
          return [
            {
              types: caption ? ['image/png', 'text/plain'] : ['image/png'],
              getType: async (type: string) =>
                new Blob([type === 'text/plain' ? caption : 'png'], { type }),
            },
          ]
        },
      },
    })
    await window.terminalOutput!('\x1b[?2004h')
    window.terminalInput = []
  })
  return input
}

async function paste(page: Page, edit = false) {
  if (edit)
    await page
      .getByRole('menubar', { name: 'Menu' })
      .getByRole('menuitem', { name: 'Edit', exact: true })
      .click()
  else await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: /^Paste/ }).click()
  await expect(
    page.getByRole('textbox', { name: 'Terminal input' }),
  ).toBeFocused()
}

for (const key of ['Escape', 'Control+c']) {
  test(
    'a held ' +
      key +
      ' cancels one upload and pending Enter, then a new paste works',
    async ({ page }) => {
      await open(page)
      await paste(page, true)
      await expect(busy(page)).toBeVisible()
      await page.keyboard.type('drop')
      await page.keyboard.press('Enter')
      if (key === 'Control+c') await page.keyboard.down('Control')
      const held = key === 'Escape' ? 'Escape' : 'c'
      await page.keyboard.down(held)
      await page.keyboard.down(held)
      await page.keyboard.up(held)
      if (key === 'Control+c') await page.keyboard.up('Control')
      await expect(busy(page)).toHaveCount(0)
      await expect(page.getByText(/Image paste canceled/)).toHaveCount(0)
      await page.keyboard.type('a')
      await paste(page)
      await expect(busy(page)).toBeVisible()
      await page.keyboard.press('Enter')
      await release(page)
      await expect.poll(() => sent(page)).toBe('a')
      await release(page)
      await expect.poll(() => sent(page)).toBe('a' + image + '\r')
      await page.keyboard.press('Escape')
      await expect.poll(() => sent(page)).toBe('a' + image + '\r\x1b')
    },
  )
}

test('a second paste of mixed content and a key stay behind the image', async ({
  page,
}) => {
  await open(page)
  await paste(page)
  await expect(busy(page)).toBeVisible()
  await page.evaluate(() => {
    window.pasteCaption = '한글 https://example.org'
  })
  await paste(page)
  await page.keyboard.type('z')
  expect(await sent(page)).toBe('')
  await release(page)
  await expect
    .poll(() => sent(page))
    .toBe(image + '\x1b[200~한글 https://example.org\x1b[201~z')
})

test('leaving the terminal cancels a pending paste and explains why', async ({
  page,
}) => {
  const input = await open(page)
  await paste(page)
  await expect(busy(page)).toBeVisible()
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Settings', exact: true }).focus()
  await expect(busy(page)).toHaveCount(0)
  await input.focus()
  await release(page)
  await page.keyboard.type('x')
  await expect.poll(() => sent(page)).toBe('x')
  await expect(
    page
      .getByText('Image paste canceled because the terminal lost focus.')
      .first(),
  ).toBeVisible()
})

test('a change of terminal mode refuses the path and drops queued keys', async ({
  page,
}) => {
  await open(page)
  await paste(page)
  await expect(busy(page)).toBeVisible()
  await page.keyboard.press('Enter')
  await page.evaluate(() => window.terminalOutput!('\x1b[?2004l'))
  await release(page)
  await expect(busy(page)).toHaveCount(0)
  await paste(page)
  await expect(
    page
      .getByText('This terminal program does not accept image pastes.')
      .first(),
  ).toBeVisible()
  await page.keyboard.type('x')
  await expect.poll(() => sent(page)).toBe('x')
})

test('a program without a known path format receives no image', async ({
  page,
}) => {
  await open(page)
  await page
    .getByRole('tab', { name: /Unknown program/ })
    .first()
    .click()
  await page.getByRole('textbox', { name: 'Terminal input' }).focus()
  await paste(page)
  await expect(page.getByText(/does not know the quotes/).first()).toBeVisible()
  expect(await sent(page)).toBe('')
})
