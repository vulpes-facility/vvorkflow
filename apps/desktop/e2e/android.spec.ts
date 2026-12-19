import { expect, test } from '@playwright/test'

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
