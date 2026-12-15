import { expect, test } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

test.beforeEach(async ({ page }) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--mail&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('tab', { name: 'Mail' }).click()
})

test('Mail filters by run and reads the full delivery without removing it', async ({
  page,
}) => {
  const active = page.getByRole('region', { name: 'Registered agents' })
  await expect(active.getByRole('button')).toHaveCount(3)
  const agent = active.getByRole('button', { name: /Antigravity/ })
  await expect(agent).toContainText('Windows / desktop-tests')
  await agent.click()
  const messages = page.getByRole('region', { name: 'Messages' })
  await expect(messages.getByRole('listitem')).toHaveCount(2)
  const reply = messages.getByRole('button', { name: /All 18 checks/ })
  await reply.press('Enter')
  await expect(messages.getByText('In reply to')).toBeVisible()
  await expect(
    messages.getByText('18f94934-7db8-488b-8fd9-db5f63e689e2'),
  ).toBeVisible()
  await expect(messages.getByText(/terminal reattached/)).toBeVisible()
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

test('Mail updates the roster and shows new mail as plain text', async ({
  page,
}) => {
  const messages = page.getByRole('region', { name: 'Messages' })
  await expect(messages.getByRole('listitem')).toHaveCount(3)
  await page.evaluate(() => window.dispatchEvent(new Event('sample-mail')))
  await expect(messages.getByRole('listitem')).toHaveCount(4)
  await expect(messages.getByText('<b>Results</b> are ready.')).toBeVisible()
  await expect(
    page.getByRole('region', { name: 'Registered agents' }).getByRole('button'),
  ).toHaveCount(2)
  await expect(messages.getByText(/All 18 checks/)).toBeVisible()
})
