import { expect, it } from 'vitest'
import {
  pluginNotices,
  pluginSummary,
  type Plugin,
} from '../src/pages/workbench/model/plugin-notices.ts'

const current: Plugin = {
  command: 'codex',
  installed: true,
  version: '1.8.0',
  reference: '1.8.0',
  bundled: true,
  conflict: false,
  legacy: false,
}

it.each(['1.7.0', '1.9.0'])(
  'shows the installed and IDE versions when switching from %s',
  (version) => {
    const plugins = [{ ...current, version, bundled: false }]
    const notices = pluginNotices(plugins, ['abc12345'])
    expect(notices.codex).toContain('Installed ' + version)
    expect(notices.codex).toContain('Use 1.8.0')
    expect(notices.codex).toContain('abc12345')
    expect(pluginSummary(plugins, notices)).toContain('update needed')
  },
)

it('distinguishes unreported versions from a known empty session list', () => {
  const plugins = [current]
  expect(pluginNotices(plugins, undefined).codex).toContain(
    'session list is unavailable',
  )
  const live = pluginNotices(plugins, ['abc12345'])
  expect(live.codex).toContain('does not report')
  expect(pluginSummary(plugins, live)).toContain('versions unavailable')
  expect(pluginSummary(plugins, pluginNotices(plugins, []))).toBeUndefined()
  expect(
    pluginNotices(
      [{ ...current, installed: false, bundled: false }],
      undefined,
    ),
  ).toEqual({})
})
