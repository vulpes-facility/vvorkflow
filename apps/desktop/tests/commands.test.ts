import { expect, it, vi } from 'vitest'
import { dispatchCommand } from '../src/pages/workbench/model/commands.ts'

it('only runs a known, available command while the workbench accepts input', () => {
  const run = vi.fn()
  const table = [{ id: 'close-tab', run }, { id: 'save' }]
  expect(dispatchCommand(table, 'close-tab', true)).toBe(false)
  expect(dispatchCommand(table, 'save', false)).toBe(false)
  expect(dispatchCommand(table, 'unknown', false)).toBe(false)
  expect(run).not.toHaveBeenCalled()
  expect(dispatchCommand(table, 'close-tab', false)).toBe(true)
  expect(run).toHaveBeenCalledTimes(1)
})
