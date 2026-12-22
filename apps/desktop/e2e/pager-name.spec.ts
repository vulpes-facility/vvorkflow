import { expect, test, type Locator, type Page } from '@playwright/test'

// The app calls agent mail Pager (docs/architecture/mail.md). No text that a
// person reads or hears in the Pager view or in Settings > Plugins says
// "mail", while the view loads and after it. An identifier, such as
// `vvorkflow-mail@vulpes` or `mail.read`, is not a word of the text.
const mail = /(?<![\w./@-])mails?(?![\w./@-])/i

/**
 * The lines of the page that a person reads or hears and that say "mail":
 * its rendered text, and the labels, descriptions, titles and placeholders of
 * its elements.
 */
const mailLines = (page: Page) =>
  page
    .locator('body')
    .evaluate<string[], { source: string; flags: string }, HTMLElement>(
      (body, { source, flags }) => {
        const word = new RegExp(source, flags)
        const names = [
          'aria-label',
          'aria-description',
          'aria-valuetext',
          'title',
          'placeholder',
          'alt',
        ]
        const texts = [body.innerText]
        for (const element of body.querySelectorAll('*'))
          for (const name of names) texts.push(element.getAttribute(name) ?? '')
        return texts
          .flatMap((text) => text.split('\n'))
          .filter((line) => word.test(line))
      },
      { source: mail.source, flags: mail.flags },
    )

const story = (id: string) =>
  `/iframe.html?id=screens-workbench--${id}&viewMode=story&globals=a11y.manual:!true`

async function pager(page: Page, id: string, ready: (page: Page) => Locator) {
  await page.goto(story(id))
  await page.getByRole('tab', { name: 'Pager' }).click()
  await expect(ready(page)).toBeVisible()
}

async function plugins(page: Page, id: string, ready: string) {
  await page.goto(story(id))
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('button', { name: 'Plugins', exact: true }).click()
  await expect(page.getByRole('button', { name: ready })).toBeVisible()
}

test('no text of the Pager view says mail while it loads', async ({ page }) => {
  await pager(page, 'pager-loading', (page) =>
    page.locator('[data-region="side-bar"]').getByRole('status'),
  )
  expect(await mailLines(page)).toEqual([])
})

test('no text of the Pager view says mail', async ({ page }) => {
  await pager(page, 'pager', (page) =>
    page.getByText('Select a room or an agent to see its messages'),
  )
  await page
    .getByRole('region', { name: 'Agents' })
    .getByRole('button', { name: /^Codex/ })
    .click()
  await page.getByRole('button', { name: /All 18 checks/ }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  expect(await mailLines(page)).toEqual([])
})

test('no text of Settings > Plugins says mail while they load', async ({
  page,
}) => {
  await plugins(page, 'agents-plugins-loading', 'Refresh plugins')
  expect(await mailLines(page)).toEqual([])
})

test('no text of Settings > Plugins says mail', async ({ page }) => {
  await plugins(page, 'agents-plugins', 'Uninstall Pager for Claude Code')
  expect(await mailLines(page)).toEqual([])
})
