import { expect, it } from 'vitest'
import {
  pluginNotices,
  pluginSummary,
  type Plugin,
} from '../src/pages/workbench/model/plugin-notices.ts'

const current: Plugin = {
  command: 'codex',
  installed: true,
  version: '1.8.1',
  reference: '1.8.1',
  bundled: true,
  conflict: false,
  legacy: false,
}

it.each(['1.7.0', '1.9.0'])(
  'shows the installed and IDE versions when switching from %s',
  (version) => {
    const plugins = [{ ...current, version, bundled: false }]
    const notices = pluginNotices(plugins, ['abc12345'], 'approved')
    expect(notices.codex).toContain('Installed ' + version)
    expect(notices.codex).toContain('Use 1.8.1')
    expect(notices.codex).toContain('abc12345')
    expect(pluginSummary(plugins, notices, 'approved')).toContain(
      'update needed',
    )
  },
)

it('distinguishes unreported versions from a known empty session list', () => {
  const plugins = [current]
  expect(pluginNotices(plugins, undefined, 'approved').codex).toContain(
    'session list is unavailable',
  )
  const live = pluginNotices(plugins, ['abc12345'], 'approved')
  expect(live.codex).toContain('does not report')
  expect(pluginSummary(plugins, live, 'approved')).toContain(
    'versions unavailable',
  )
  expect(
    pluginSummary(plugins, pluginNotices(plugins, [], 'approved'), 'approved'),
  ).toBeUndefined()
  expect(
    pluginNotices(
      [{ ...current, installed: false, bundled: false }],
      undefined,
      'approved',
    ),
  ).toEqual({})
})

it.each([
  'unapproved',
  'disabled',
  'timeout',
  'unavailable',
  'noProgram',
  'incomplete',
] as const)('keeps Pager approval guidance for %s', (status) => {
  const notices = pluginNotices([current], [], status)
  expect(notices.codex).toContain('/hooks in Codex')
  expect(pluginSummary([current], notices, status)).toContain('/hooks in Codex')
  expect(pluginNotices([current], [], 'approved')).toEqual({})
})
