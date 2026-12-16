import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

// The engine settings (docs/architecture/peers.md, "Remote access",
// "Connection manager").
declare global {
  interface Window {
    pickedEngine?: string | null
  }
}

const story =
  '/iframe.html?id=screens-workbench--engines&viewMode=story&globals=a11y.manual:!true'
const token = '0123456789abcdefghijklmnopqrstuvwxyz'

async function openEngines(page: Page, url = story) {
  await page.goto(url)
  const engine = page.getByRole('button', { name: /^Local engine/ })
  // WebKit gives no focus to a button on a click, so the keys open it.
  await engine.focus()
  await page.keyboard.press('Enter')
  const connections = page.getByRole('group', { name: 'Engine connections' })
  await expect(connections).toBeVisible()
  return { engine, connections }
}

test('retrying a mail credential keeps the local window in place', async ({
  page,
}) => {
  const { connections } = await openEngines(
    page,
    story.replace('--engines', '--engines-locked'),
  )
  const retry = connections.getByRole('button', {
    name: 'Retry access to Build box',
  })
  await expect(connections.getByText('Credential unavailable')).toBeVisible()
  await retry.click()
  await expect(retry).toHaveCount(0)
  await expect(connections.getByText('Credential unavailable')).toHaveCount(0)
  await expect(
    connections.getByRole('button', { name: 'Switch to Build box' }),
  ).toBeVisible()
  expect(await page.evaluate(() => window.pickedEngine)).toBeUndefined()
})

test('the status bar opens Engine in Settings and reuses the tab after a search', async ({
  page,
}) => {
  const { engine, connections } = await openEngines(page)
  const tab = page.getByRole('tab', { name: 'Settings', exact: true })
  const search = page.getByRole('textbox', { name: 'Search settings' })
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  await expect(search).toBeFocused()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: 'Manage engines' }),
  ).toHaveCount(0)
  const rows = connections
    .getByRole('list', { name: 'Engines' })
    .getByRole('listitem')
  await expect(connections).toHaveAccessibleDescription(/remote connections/i)
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText('Local engine')
  await expect(rows.first()).toContainText('In use')
  await expect(rows.first()).toContainText('Running')
  await expect(rows.first()).toContainText('v0.8.0')
  await expect(rows.nth(1)).not.toContainText('v0.8.0')
  await expect(rows.nth(1)).toContainText('Build box127.0.0.1:7878')
  // The engine in use has no Switch or Remove button.
  await expect(rows.first().getByRole('button')).toHaveCount(0)

  await page.evaluate(() =>
    Promise.allSettled(
      document.getAnimations().map((animation) => animation.finished),
    ),
  )
  const results = await new AxeBuilder({ page })
    .include('.dv-content-container')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(results.violations.map(({ id }) => id)).toEqual([])

  await search.fill('appearance')
  await expect(connections).toBeHidden()
  await page.getByRole('tab', { name: 'Welcome' }).click()
  await engine.click()
  await expect(tab).toHaveCount(1)
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  await expect(search).toHaveValue('')
  await expect(connections).toBeVisible()
  await expect(search).toBeFocused()
  await page.getByRole('button', { name: 'Appearance', exact: true }).click()
  await engine.click()
  await expect(connections).toBeVisible()
  await expect(tab).toHaveCount(1)
})

test('the command palette jumps to Engine in a compact window without keeping a hidden pairing open', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto(story)
  await page.getByRole('tab', { name: 'Explorer' }).focus()
  await page.keyboard.press('F1')
  await page.getByRole('combobox', { name: 'Command' }).fill('Engine settings')
  await page.getByRole('option', { name: /Engine settings/ }).click()
  const picker = page.getByRole('button', { name: /Settings category/ })
  await expect(picker).toContainText('Engine')
  const allow = page.getByRole('button', { name: 'Allow pairing' })
  await allow.click()
  await expect(page.getByText('8501 1934')).toBeVisible()
  await page.getByRole('tab', { name: 'Welcome' }).click()
  await page.getByRole('tab', { name: 'Settings', exact: true }).click()
  await expect(allow).toBeVisible()
  await expect(page.getByText('8501 1934')).toHaveCount(0)
})

test('a remote engine is added after a refused address, and removed', async ({
  page,
}) => {
  const { connections } = await openEngines(page)
  await connections.getByRole('button', { name: 'Advanced' }).click()
  await connections.getByRole('button', { name: 'Local forward' }).click()
  const add = connections.getByRole('button', { name: 'Add' })
  await expect(add).toBeDisabled()
  await connections.getByRole('textbox', { name: 'Name' }).fill('Lab')
  const address = connections.getByRole('textbox', { name: 'Address' })
  await address.fill('invalid.example:7878')
  // The token is a password field: its text does not show.
  await connections.getByLabel('Token').fill(token)
  await add.click()
  await expect(connections.getByRole('alert')).toBeVisible()
  await expect(address).toHaveAccessibleDescription(
    /^The address must be a port on this computer/,
  )

  await address.fill('127.0.0.1:9000')
  await connections.getByLabel('Token').fill(token)
  await add.click()
  const lab = connections.getByRole('listitem').filter({ hasText: 'Lab' })
  await expect(lab).toContainText('127.0.0.1:9000')
  await expect(connections.getByLabel('Token')).toHaveCount(0)

  await lab.getByRole('button', { name: 'Remove Lab' }).click()
  await lab.getByRole('button', { name: 'Remove engine' }).click()
  await expect(lab).toHaveCount(0)
})

test('Switch requires confirmation and only changes this window', async ({
  page,
}) => {
  const { connections } = await openEngines(page)
  await connections.getByRole('button', { name: 'Switch to Build box' }).click()
  expect(await page.evaluate(() => window.pickedEngine)).toBeUndefined()
  await connections.getByRole('button', { name: 'Switch window' }).click()
  await expect.poll(() => page.evaluate(() => window.pickedEngine)).toBe('1')
})

test('direct engines use a public certificate and never reuse the token', async ({
  page,
}) => {
  const { connections } = await openEngines(page)
  await connections.getByRole('button', { name: 'Advanced' }).click()
  await connections.getByRole('button', { name: 'Local forward' }).click()
  await connections.getByLabel('Token').fill(token)
  await connections.getByRole('button', { name: 'Back' }).click()
  await connections.getByRole('button', { name: 'Device certificate' }).click()
  await connections.getByLabel('Name', { exact: true }).fill('Mac')
  const address = connections.getByLabel('Address', { exact: true })
  await address.fill('wss://100.64.0.2:7879')
  const peer = connections.getByLabel('Remote device certificate')
  await expect(peer).toHaveValue('')
  await expect(connections.getByRole('button', { name: 'Add' })).toBeDisabled()
  await connections
    .getByRole('button', { name: 'Show this computer’s certificate' })
    .click()
  await expect(
    connections.getByLabel('This computer’s public certificate'),
  ).toHaveValue('sample-public-certificate')
  await peer.fill('verified-remote-certificate')
  await address.fill('100.64.0.2:7879')
  await expect(peer).toHaveValue('')
  await expect(connections.getByLabel('Token')).toHaveCount(0)
  await peer.fill('verified-remote-certificate')
  await connections.getByRole('button', { name: 'Add' }).click()
  await expect(
    connections.getByRole('listitem').filter({ hasText: 'Mac' }),
  ).toContainText('wss://100.64.0.2:7879')
})

test('a pairing saves a direct engine only after explicit confirmation', async ({
  page,
}) => {
  const { connections } = await openEngines(page)
  await expect(connections.getByText('Mail connected')).toBeVisible()
  await connections.getByRole('button', { name: 'Pair a device' }).click()
  await expect(
    connections.getByRole('button', { name: 'Pair', exact: true }),
  ).toBeDisabled()
  await connections.getByLabel('Name', { exact: true }).fill('Evo')
  await connections
    .getByLabel('Address', { exact: true })
    .fill('wss://100.64.0.2:7879')
  const pair = connections.getByRole('button', { name: 'Pair', exact: true })
  await pair.click()
  await expect(connections.getByText('8501 1934')).toBeVisible()
  await expect(connections.getByLabel('Remote device certificate')).toHaveCount(
    0,
  )
  const use = connections.getByRole('button', { name: 'Switch to Evo' })
  await expect(use).toHaveCount(0)
  await connections.getByRole('button', { name: 'Reject' }).click()
  await expect(use).toHaveCount(0)
  await pair.click()
  await expect(connections.getByLabel('Agent mail')).not.toBeChecked()
  await connections.getByLabel('Read files').check()
  await connections.getByRole('button', { name: 'Codes match' }).click()
  await expect(use).toBeVisible()
  await expect(connections.getByText('Read files')).toBeVisible()
  await expect(connections.getByText('Mail disconnected')).toHaveCount(0)
  await connections.getByRole('button', { name: 'Manage permissions' }).click()
  await connections.getByLabel('Read files').uncheck()
  await connections.getByRole('button', { name: 'Save permissions' }).click()
  await expect(connections.getByText('Nothing shared')).toBeVisible()
  await expect(use).toBeVisible()
  await expect(connections.getByText('Device paired')).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => window.pickedEngine))
    .toBeUndefined()
})

test('a busy port keeps remote connections on until the owner turns them off', async ({
  page,
}) => {
  const { connections } = await openEngines(
    page,
    story.replace('--engines', '--engines-waiting'),
  )
  const toggle = connections.getByRole('switch', { name: 'Remote connections' })
  await expect(toggle).toBeChecked()
  const saved = connections.getByRole('button', { name: 'Switch to Build box' })
  await expect(saved).toBeDisabled()
  await expect(
    connections.getByRole('status').filter({ hasText: /retry/i }),
  ).toBeVisible()
  await expect(
    connections.getByRole('button', { name: 'Pair a device' }),
  ).toHaveCount(0)
  await connections.getByRole('button', { name: 'Edit address' }).click()
  await expect(connections.getByRole('combobox')).toHaveValue('100.64.0.2:7879')
  await connections.getByRole('button', { name: 'Cancel' }).click()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await expect(connections.getByText(/retrying/i)).toHaveCount(0)
  await expect(saved).toHaveCount(0)
  await toggle.click()
  await expect(saved).toBeEnabled()
  await expect(connections.getByLabel('Connection address')).toHaveValue(
    'wss://100.64.0.2:7879',
  )
})

test('turning off remote connections hides both directions and keeps the saved devices', async ({
  page,
}) => {
  const { connections } = await openEngines(page)
  const toggle = connections.getByRole('switch', { name: 'Remote connections' })
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  for (const name of [
    'Pair a device',
    'Allow pairing',
    'Switch to Build box',
    'Advanced',
  ]) {
    await expect(connections.getByRole('button', { name })).toHaveCount(0)
  }
  await expect(connections.getByLabel('Connection address')).toHaveCount(0)
  await toggle.click()
  await expect(toggle).toBeChecked()
  await expect(
    connections.getByRole('button', { name: 'Switch to Build box' }),
  ).toBeVisible()
})
