import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }))
const { invoke } = await import('@tauri-apps/api/core')
const { readProjectSettings, terminalProfileFromSettings } =
  await import('@/shared/api')
const shell = (name: string) => ({
  name,
  program: '/bin/' + name,
  arguments: [],
  default: false,
})
beforeEach(() => vi.mocked(invoke).mockReset())

it('resolves project and workspace settings against PC shell profiles in order', async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce({
      text: JSON.stringify({ terminalProfile: 'fish' }),
      version: 'abc',
    })
    .mockResolvedValue([shell('bash'), shell('fish')])
  const project = await readProjectSettings('/projects/example')
  expect(
    await terminalProfileFromSettings(project.settings.terminalProfile, 'bash'),
  ).toBe('fish')
  expect(await terminalProfileFromSettings('missing', null, 'bash')).toBe(
    'bash',
  )
  expect(await terminalProfileFromSettings('missing')).toBeUndefined()
})

it('never starts a launcher or installer selected by a settings file', async () => {
  const install = 'vvorkflow/plugin/codex'
  const setup = 'vvorkflow/plugin/setup/claude,codex'
  const launcher = 'vvorkflow/mail/codex/path'
  expect(
    await terminalProfileFromSettings(
      null,
      install,
      setup,
      launcher,
      undefined,
    ),
  ).toBeUndefined()
  expect(invoke).not.toHaveBeenCalled()
  vi.mocked(invoke).mockResolvedValue([
    shell(install),
    shell(setup),
    shell(launcher),
    shell('bash'),
  ])
  expect(
    await terminalProfileFromSettings(install, setup, launcher, 'bash'),
  ).toBe('bash')
})
