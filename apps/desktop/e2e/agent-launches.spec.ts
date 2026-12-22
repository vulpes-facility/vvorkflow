import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

declare global {
  interface Window {
    /** The policies that the sample engine kept, in their order. */
    launchPolicies?: {
      enabled: boolean
      profiles: { codex: { models: string[]; defaultModel?: string | null } }
    }[]
  }
}

// Settings > Agents, Agent launches (docs/architecture/workbench.md,
// "Settings"): each change goes to the engine, which alone checks it, and a
// refusal shows at its field without a move of the layout.

const policies = (page: Page) => page.evaluate(() => window.launchPolicies)

test('the owner turns launches on, refreshes the models, and sees the refusal of a conflict at its field', async ({
  page,
}) => {
  await page.goto(
    '/iframe.html?id=screens-workbench--settings-harnesses&viewMode=story&globals=a11y.manual:!true',
  )
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page
    .getByRole('navigation', { name: 'Settings categories' })
    .getByRole('button', { name: 'Agents' })
    .click()
  const launches = page.getByRole('group', { name: 'Agent launches' })
  const on = launches.getByRole('switch', { name: 'Agent launches' })
  await expect(on).not.toBeChecked()
  await on.click()
  await expect(on).toBeChecked()
  expect((await policies(page))?.at(-1)?.enabled).toBe(true)

  // A refresh reads the programs again: Codex lists a new model, and
  // Antigravity fails, so it keeps the choices of the read before.
  const codex = launches.getByRole('region', { name: 'Codex' })
  await codex.getByRole('button', { name: 'Add model…' }).click()
  await expect(page.getByRole('option')).toHaveText([
    'GPT-5.5 (gpt-5.5), CLI default',
  ])
  await page.keyboard.press('Escape')
  await launches.getByRole('button', { name: 'Refresh models' }).click()
  await expect(launches.getByRole('status')).toContainText(/Last refresh/)
  const agy = launches.getByRole('region', { name: 'Antigravity' })
  await expect(
    agy.getByRole('button', { name: 'Antigravity models warning' }),
  ).toBeVisible()
  await agy.getByRole('button', { name: 'Add model…' }).click()
  await expect(page.getByRole('option')).toHaveText([
    'Gemini 3 Pro (gemini-3-pro), CLI default',
  ])
  await page.keyboard.press('Escape')

  // The picker hides the models that the profile allows, and a model by
  // hand that the program does not list has the mark.
  await codex.getByRole('button', { name: 'Add model…' }).click()
  await page.getByRole('option', { name: /gpt-5\.5-mini/ }).click()
  const models = codex.getByRole('list', { name: 'Models' })
  await expect(models.getByRole('listitem')).toHaveText(['gpt-5.5-mini'])
  await codex.getByRole('button', { name: 'Add model…' }).click()
  await expect(page.getByRole('option')).toHaveText([
    'GPT-5.5 (gpt-5.5), CLI default',
  ])
  await page.keyboard.press('Escape')
  const typed = codex.getByRole('textbox', { name: 'Models: model by hand' })
  await typed.fill('gpt-4.1')
  await typed.press('Enter')
  await expect(typed).toHaveValue('')
  await expect(models.getByRole('listitem')).toHaveText([
    'gpt-5.5-mini',
    'gpt-4.1Not listed by CLI',
  ])
  expect((await policies(page))?.at(-1)?.profiles.codex.models).toEqual([
    'gpt-5.5-mini',
    'gpt-4.1',
  ])

  // An effort by hand that the program does not list has the mark too.
  const effort = codex.getByRole('textbox', {
    name: 'Efforts: effort by hand',
  })
  await effort.fill('ultra')
  await effort.press('Enter')
  await expect(
    codex.getByRole('list', { name: 'Efforts' }).getByRole('listitem'),
  ).toHaveText(['ultraNot listed by CLI'])

  // The removal of the default model clears the default in the same save.
  await codex.getByRole('button', { name: 'Default model CLI default' }).click()
  await page.getByRole('option', { name: 'gpt-5.5-mini' }).click()
  await expect(
    codex.getByRole('button', { name: 'Default model gpt-5.5-mini' }),
  ).toBeVisible()
  await codex.getByRole('button', { name: 'Remove model gpt-5.5-mini' }).click()
  await expect(
    codex.getByRole('button', { name: 'Default model CLI default' }),
  ).toBeVisible()
  expect((await policies(page))?.at(-1)?.profiles.codex).toMatchObject({
    models: ['gpt-4.1'],
    defaultModel: null,
  })

  // The arguments of Claude Code set the model, so the engine refuses to
  // approve Claude Code with a model: the switch stays off, and the reason
  // shows at the models of Claude Code.
  const claude = launches.getByRole('region', { name: 'Claude Code' })
  await claude.getByRole('button', { name: 'Add model…' }).click()
  await page.getByRole('option', { name: /^Opus \(opus\)/ }).click()
  await expect(claude.getByRole('list', { name: 'Models' })).toHaveText('opus')
  const kept = (await policies(page))?.length
  // The place of the profile in the section, which can scroll.
  const place = () =>
    claude.evaluate((region) => {
      const box = region.getBoundingClientRect()
      const top = region.closest('[role="group"]')!.getBoundingClientRect().top
      return [box.top - top, box.width, box.height]
    })
  const before = await place()
  const approve = claude.getByRole('switch', { name: 'Claude Code' })
  await approve.click()
  const problem = claude.getByRole('button', { name: 'Models error' })
  await expect(problem).toBeVisible()
  await expect(approve).not.toBeChecked()
  await expect(claude.getByRole('alert')).toHaveText(
    /set the model with --model/,
  )
  expect(await place()).toEqual(before)
  expect((await policies(page))?.length).toBe(kept)
  await expect(
    (await new AxeBuilder({ page }).include('[data-tab-focus]').analyze())
      .violations,
  ).toEqual([])

  // A change that the engine keeps clears the refusal.
  await claude.getByRole('button', { name: 'Remove model opus' }).click()
  await expect(problem).toHaveCount(0)
})
