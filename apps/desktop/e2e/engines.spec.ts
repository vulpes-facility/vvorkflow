import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

// The connection manager (docs/architecture.md, "Remote access",
// "Connection manager").
declare global {
  interface Window {
    pickedEngine?: string | null
  }
}

const story =
  '/iframe.html?id=screens-workbench--engines&viewMode=story&globals=a11y.manual:!true'
const token = '0123456789abcdefghijklmnopqrstuvwxyz'

async function openEngines(page: Page) {
  await page.goto(story)
  const engine = page.getByRole('button', { name: /^Local engine/ })
  // WebKit gives no focus to a button on a click, so the keys open it.
  await engine.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Engines' })
  await expect(dialog).toBeVisible()
  return { engine, dialog: page.getByRole('dialog') }
}

test('the engine in the status bar opens the connection manager, and Escape gives the focus back', async ({
  page,
}) => {
  const { engine, dialog } = await openEngines(page)
  const rows = dialog
    .getByRole('list', { name: 'Engines' })
    .getByRole('listitem')
  await expect(dialog).toHaveAccessibleDescription(
    /Choose the engine for this window/,
  )
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText('Local engine')
  await expect(rows.first()).toContainText('In use')
  await expect(rows.first()).toContainText('Running')
  await expect(rows.first()).toContainText('v0.8.0')
  await expect(rows.nth(1)).not.toContainText('v0.8.0')
  await expect(rows.nth(1)).toContainText('Build box127.0.0.1:7878')
  // The engine in use has no Switch or Remove button.
  await expect(rows.first().getByRole('button')).toHaveCount(0)

  // The popup fades in, and its colors are final only after the animation.
  await page.evaluate(() =>
    Promise.allSettled(
      document.getAnimations().map((animation) => animation.finished),
    ),
  )
  const results = await new AxeBuilder({ page })
    .include('[data-slot="dialog-content"]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(results.violations.map(({ id }) => id)).toEqual([])

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(engine).toBeFocused()
})

test('a remote engine is added after a refused address, and removed', async ({
  page,
}) => {
  const { dialog } = await openEngines(page)
  await dialog.getByRole('button', { name: 'Advanced' }).click()
  await dialog.getByRole('button', { name: 'Local forward' }).click()
  const add = dialog.getByRole('button', { name: 'Add' })
  await expect(add).toBeDisabled()
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Lab')
  const address = dialog.getByRole('textbox', { name: 'Address' })
  await address.fill('invalid.example:7878')
  // The token is a password field: its text does not show.
  await dialog.getByLabel('Token').fill(token)
  await add.click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(address).toHaveAccessibleDescription(
    /^The address must be a port on this computer/,
  )

  await address.fill('127.0.0.1:9000')
  await dialog.getByLabel('Token').fill(token)
  await add.click()
  const lab = dialog.getByRole('listitem').filter({ hasText: 'Lab' })
  await expect(lab).toContainText('127.0.0.1:9000')
  await expect(dialog.getByLabel('Token')).toHaveCount(0)

  await lab.getByRole('button', { name: 'Remove Lab' }).click()
  await lab.getByRole('button', { name: 'Remove engine' }).click()
  await expect(lab).toHaveCount(0)
})

test('Switch requires confirmation and only changes this window', async ({
  page,
}) => {
  const { dialog } = await openEngines(page)
  await dialog.getByRole('button', { name: 'Switch to Build box' }).click()
  expect(await page.evaluate(() => window.pickedEngine)).toBeUndefined()
  await dialog.getByRole('button', { name: 'Switch window' }).click()
  await expect.poll(() => page.evaluate(() => window.pickedEngine)).toBe('1')
})

test('direct engines use a public certificate and never reuse the token', async ({
  page,
}) => {
  const { dialog } = await openEngines(page)
  await dialog.getByRole('button', { name: 'Advanced' }).click()
  await dialog.getByRole('button', { name: 'Local forward' }).click()
  await dialog.getByLabel('Token').fill(token)
  await dialog.getByRole('button', { name: 'Back' }).click()
  await dialog.getByRole('button', { name: 'Device certificate' }).click()
  await dialog.getByLabel('Name', { exact: true }).fill('Mac')
  const address = dialog.getByLabel('Address', { exact: true })
  await address.fill('wss://100.64.0.2:7879')
  const peer = dialog.getByLabel('Remote device certificate')
  await expect(peer).toHaveValue('')
  await expect(dialog.getByRole('button', { name: 'Add' })).toBeDisabled()
  await dialog
    .getByRole('button', { name: 'Show this computer’s certificate' })
    .click()
  await expect(
    dialog.getByLabel('This computer’s public certificate'),
  ).toHaveValue('sample-public-certificate')
  await peer.fill('verified-remote-certificate')
  await address.fill('100.64.0.2:7879')
  await expect(peer).toHaveValue('')
  await expect(dialog.getByLabel('Token')).toHaveCount(0)
  await peer.fill('verified-remote-certificate')
  await dialog.getByRole('button', { name: 'Add' }).click()
  await expect(
    dialog.getByRole('listitem').filter({ hasText: 'Mac' }),
  ).toContainText('wss://100.64.0.2:7879')
})

test('a pairing saves a direct engine only after explicit confirmation', async ({
  page,
}) => {
  const { dialog } = await openEngines(page)
  await expect(dialog.getByText('Mail connected')).toBeVisible()
  await dialog.getByRole('button', { name: 'Pair a device' }).click()
  await expect(
    dialog.getByRole('button', { name: 'Pair', exact: true }),
  ).toBeDisabled()
  await dialog.getByLabel('Name', { exact: true }).fill('Evo')
  await dialog
    .getByLabel('Address', { exact: true })
    .fill('wss://100.64.0.2:7879')
  const pair = dialog.getByRole('button', { name: 'Pair', exact: true })
  await pair.click()
  await expect(dialog.getByText('8501 1934')).toBeVisible()
  await expect(dialog.getByLabel('Remote device certificate')).toHaveCount(0)
  const use = dialog.getByRole('button', { name: 'Switch to Evo' })
  await expect(use).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Reject' }).click()
  await expect(use).toHaveCount(0)
  await pair.click()
  await expect(dialog.getByLabel('Agent mail')).not.toBeChecked()
  await dialog.getByLabel('Read files').check()
  await dialog.getByRole('button', { name: 'Codes match' }).click()
  await expect(use).toBeVisible()
  await expect(dialog.getByText('Read files')).toBeVisible()
  await expect(dialog.getByText('Mail disconnected')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Manage permissions' }).click()
  await dialog.getByLabel('Read files').uncheck()
  await dialog.getByRole('button', { name: 'Save permissions' }).click()
  await expect(dialog.getByText('Nothing shared')).toBeVisible()
  await expect(use).toBeVisible()
  await expect(dialog.getByText('Device paired')).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => window.pickedEngine))
    .toBeUndefined()
})

test('turning off remote connections hides both directions and keeps the saved devices', async ({
  page,
}) => {
  const { dialog } = await openEngines(page)
  const toggle = dialog.getByRole('switch', { name: 'Remote connections' })
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  for (const name of [
    'Pair a device',
    'Allow pairing',
    'Switch to Build box',
    'Advanced',
  ]) {
    await expect(dialog.getByRole('button', { name })).toHaveCount(0)
  }
  await expect(dialog.getByLabel('Connection address')).toHaveCount(0)
  await toggle.click()
  await expect(toggle).toBeChecked()
  await expect(
    dialog.getByRole('button', { name: 'Switch to Build box' }),
  ).toBeVisible()
})
