import { expect, it } from 'vitest'
import { serverUpdateAvailable } from '@/pages/workbench/model/server-update'

it('only signals an older remote stable release from the current greeting', () => {
  expect(serverUpdateAvailable('build', '0.9.7', '0.10.0')).toBe(true)
  expect(serverUpdateAvailable('build', '0.19.1', '0.19.2')).toBe(true)
  expect(serverUpdateAvailable('build', '0.19.1', '1.0.0')).toBe(true)
  expect(serverUpdateAvailable('build', '0.20.0', '0.19.9')).toBe(false)
  expect(serverUpdateAvailable('build', '0.20.0', '0.20.0')).toBe(false)
  for (const local of [undefined, null, ''])
    expect(serverUpdateAvailable(local, '0.9.7', '0.10.0')).toBe(false)
  for (const bad of [
    undefined,
    '',
    'v0.1.0',
    '0.9',
    '0.09.0',
    '0.9.0-dev.1+abc1234',
    '0.0.9007199254740993',
  ]) {
    expect(serverUpdateAvailable('build', bad, '1.0.0')).toBe(false)
    expect(serverUpdateAvailable('build', '0.0.0', bad)).toBe(false)
  }
})
