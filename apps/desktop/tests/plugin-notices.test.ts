import { expect, it } from 'vitest'
import {
  observeRuns,
  pagerKey,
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
    expect(pluginSummary(plugins, notices, 'approved', ['abc12345'])).toContain(
      'update needed',
    )
  },
)

it('distinguishes an unknown session list from sessions to restart', () => {
  const plugins = [current]
  const unknown = pluginNotices(plugins, null, 'approved')
  expect(unknown.codex).toContain('session list is unavailable')
  expect(pluginSummary(plugins, unknown, 'approved', null)).toContain(
    'Cannot tell',
  )
  const live = pluginNotices(plugins, ['abc12345'], 'approved')
  expect(live.codex).toContain('Restart sessions abc12345')
  expect(pluginSummary(plugins, live, 'approved', ['abc12345'])).toBe(
    'Restart 1 Codex session after the Pager change',
  )
  expect(pluginNotices(plugins, [], 'approved')).toEqual({})
  expect(pluginSummary(plugins, {}, 'approved', [])).toBeUndefined()
  expect(
    pluginNotices(
      [{ ...current, installed: false, bundled: false }],
      null,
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
  expect(pluginSummary([current], notices, status, [])).toContain(
    '/hooks in Codex',
  )
  expect(pluginNotices([current], [], 'approved')).toEqual({})
})

const before = pagerKey([{ ...current, version: '1.7.0', bundled: false }])
const after = pagerKey([current])

it('keys Pager by its registration and version', () => {
  expect(before).not.toBe(after)
  expect(pagerKey([{ ...current, reference: '1.9.0' }])).toBe(after)
  expect(pagerKey([{ ...current, installed: false }])).toBe('')
})

it('shows no restart without a Pager change, even with running sessions', () => {
  const record = { key: after, at: 1, runs: [] }
  expect(observeRuns(record, after, 2, ['a', 'b'])).toBe(record)
})

it('lists only the runs alive at the change until they end', () => {
  const changed = observeRuns({ key: before, at: 1, runs: [] }, after, 2, [
    'a',
    'b',
  ])
  expect(changed).toEqual({ key: after, at: 2, runs: ['a', 'b'] })
  const started = observeRuns(changed, after, 3, ['a', 'b', 'c'])
  expect(started).toBe(changed)
  const ended = observeRuns(started, after, 4, ['b', 'c'])
  expect(ended?.runs).toEqual(['b'])
  expect(observeRuns(ended, after, 5, ['a', 'b', 'c'])).toBe(ended)
  expect(observeRuns(ended, after, 6, ['c'])?.runs).toEqual([])
})

it('treats the runs of the first session list as earlier runs', () => {
  expect(observeRuns(undefined, after, 1, undefined)).toBeUndefined()
  expect(observeRuns(undefined, after, 1, ['a'])?.runs).toEqual(['a'])
})

it('reports an unknown result until a session list arrives after a change', () => {
  const unknown = observeRuns(
    { key: before, at: 1, runs: [] },
    after,
    2,
    undefined,
  )
  expect(unknown?.runs).toBeNull()
  expect(observeRuns(unknown, after, 3, undefined)).toBe(unknown)
  expect(observeRuns(unknown, after, 4, ['a'])?.runs).toEqual(['a'])
})

it('keeps the record of the window with the newer inventory', () => {
  const first = observeRuns({ key: before, at: 1, runs: [] }, after, 5, ['a'])
  // Another window still has the inventory from before the change.
  expect(observeRuns(first, before, 3, ['a', 'b'])).toBe(first)
  // Its next inventory shows the change and keeps the runs of the first window.
  expect(observeRuns(first, after, 6, ['a', 'b'])).toBe(first)
  // A change back is a new change.
  expect(observeRuns(first, before, 7, ['a', 'b'])?.runs).toEqual(['a', 'b'])
})
