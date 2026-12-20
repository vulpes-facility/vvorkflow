import { expect, test } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

test.beforeEach(async ({ page }) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--pager&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Pager' }).click()
})

test('Pager centers local and remote icons in each agent row', async ({
  page,
}) => {
  const agents = page.getByRole('region', { name: 'Registered agents' })
  const rows = agents.getByRole('button')
  await expect(rows).toHaveCount(3)
  const codex = agents.getByRole('button', { name: /Codex/ })
  await expect(codex.getByText('MacBook-Pro / vvorkflow')).toBeVisible()
  await expect(agents.getByText('MacBook-Pro / design')).toBeVisible()
  const id = codex.getByText('843d', { exact: true })
  await id.hover()
  await expect(page.getByRole('tooltip')).toContainText(
    '843de0c5-5138-4785-affd-fcb12ce5b757',
  )
  await page.keyboard.press('Escape')
  for (const row of await rows.all()) {
    const offset = await row.evaluate((button) => {
      const bounds = button.getBoundingClientRect()
      const icon = button.querySelector('svg')!.getBoundingClientRect()
      return (icon.top + icon.bottom - bounds.top - bounds.bottom) / 2
    })
    expect(Math.abs(offset)).toBeLessThanOrEqual(1)
  }
})

test('Pager filters by run and reads the full delivery without removing it', async ({
  page,
}) => {
  const active = page.getByRole('region', { name: 'Registered agents' })
  await expect(active.getByRole('button')).toHaveCount(3)
  const agent = active.getByRole('button', { name: /Antigravity/ })
  await expect(
    agent.getByText('Studio-PC / desktop-tests', { exact: true }),
  ).toBeVisible()
  await agent.click()
  const messages = page.getByRole('region', { name: 'Messages' })
  await expect(messages.getByRole('listitem')).toHaveCount(2)
  const reply = messages.getByRole('button', { name: /All 18 checks/ })
  await reply.press('Enter')
  await expect(messages.getByText(/terminal reattached/)).toBeVisible()
  await expect(messages.getByText('In reply to')).toBeHidden()
  await messages.getByText('Delivery details').press('Enter')
  await expect(messages.getByText('In reply to')).toBeVisible()
  await expect(
    messages.getByText('18f94934-7db8-488b-8fd9-db5f63e689e2'),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Clear agent filter' }).click()
  await expect(messages.getByRole('listitem')).toHaveCount(3)
  await expect(
    (
      await new AxeBuilder({ page })
        .include('[data-region="side-bar"]')
        .analyze()
    ).violations,
  ).toEqual([])
})

test('Pager updates the roster and shows a new message as plain text', async ({
  page,
}) => {
  const messages = page.getByRole('region', { name: 'Messages' })
  await expect(messages.getByRole('listitem')).toHaveCount(3)
  await page.evaluate(() => window.dispatchEvent(new Event('sample-mail')))
  await expect(messages.getByRole('listitem')).toHaveCount(4)
  const delivery = messages.getByRole('button', {
    name: /Codex 843d to Codex ca5a/,
  })
  await expect(delivery.getByText('<b>Results</b> are ready.')).toBeVisible()
  await delivery.press('Space')
  await messages.getByText('Delivery details').click()
  await expect(messages.getByText('Codex ca5acdc2')).toBeVisible()
  await delivery.press('Space')
  await expect(delivery).toHaveAttribute('aria-expanded', 'false')
  await expect(
    page.getByRole('region', { name: 'Registered agents' }).getByRole('button'),
  ).toHaveCount(2)
  await expect(messages.getByText(/All 18 checks/)).toBeVisible()
})

test('Rooms keeps a two-line preview and expands the description with members', async ({
  page,
}) => {
  const rooms = page.getByRole('region', { name: 'Rooms' })
  const win = rooms.getByRole('button', { name: /win-tests/ })
  const description = win.getByText(/Windows installer checks/)
  await expect(description).toBeVisible()
  await expect(description).toHaveCSS('text-overflow', 'ellipsis')
  expect(
    await description.evaluate((el) => el.scrollWidth > el.clientWidth),
  ).toBe(true)
  await expect(rooms.getByText('No description')).toBeVisible()
  await win.press('Enter')
  await expect(win).toHaveAttribute('aria-expanded', 'true')
  await expect(description).toHaveText(/before and after the update\.$/)
  expect(
    await description.evaluate(
      (el) =>
        el.scrollWidth <= el.clientWidth &&
        el.clientHeight > parseFloat(getComputedStyle(el).lineHeight),
    ),
  ).toBe(true)
  const members = rooms.getByRole('region', { name: 'Registered agents' })
  await expect(members.getByRole('button')).toHaveCount(2)
  await expect(members.getByText('Studio-PC / desktop-tests')).toBeVisible()
  await expect(members.getByText('MacBook-Pro / vvorkflow')).toBeVisible()
  await expect(members.getByText('Claude Code')).toHaveCount(0)
  await win.press('Space')
  await expect(win).toHaveAttribute('aria-expanded', 'false')
  await expect(members).toHaveCount(0)
  await expect(
    page.getByRole('region', { name: 'Registered agents' }).getByRole('button'),
  ).toHaveCount(3)
})

test('Pager filters the roster and deliveries by room without joining', async ({
  page,
}) => {
  const rooms = page.getByRole('region', { name: 'Rooms' })
  const agents = page
    .getByRole('region', { name: 'Registered agents' })
    .getByRole('button')
  const messages = page.getByRole('region', { name: 'Messages' })
  const win = rooms.getByRole('button', { name: /win-tests/ })
  await win.click()
  await expect(rooms.getByText('Windows installer checks')).toBeVisible()
  await expect(agents).toHaveCount(2)
  await expect(messages.getByRole('listitem')).toHaveCount(2)
  await rooms.getByRole('button', { name: /release/ }).press('Space')
  await expect(messages.getByRole('listitem')).toHaveCount(1)
  await messages.getByRole('button', { name: /update is ready/ }).click()
  await messages.getByText('Delivery details').click()
  await expect(messages.getByText('Broadcast')).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('sample-mail')))
  await expect(messages.getByRole('listitem')).toHaveCount(4)
  await expect(rooms.getByRole('heading', { name: 'Rooms 0' })).toBeVisible()
  await expect(rooms.getByText('No rooms')).toBeVisible()
  await expect(rooms.getByRole('button')).toHaveCount(0)
  await expect(agents).toHaveCount(2)
})
