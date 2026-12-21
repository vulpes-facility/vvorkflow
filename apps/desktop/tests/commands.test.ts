import { expect, it, vi } from 'vitest'
import {
  dispatchCommand,
  matchChoices,
} from '../src/pages/workbench/model/commands.ts'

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

it('finds a choice by its name or an alias in any letter case, the exact ones first', () => {
  const options = [
    { id: 'build', name: 'Build system' },
    { id: 'python', name: 'Python', aliases: ['BUILD', 'py'] },
  ]
  const ids = (text: string) => matchChoices(options, text).map(({ id }) => id)
  expect(ids('build')).toEqual(['python', 'build'])
  expect(ids('Build')).toEqual(['python', 'build'])
  expect(ids('PY')).toEqual(['python'])
  expect(ids('system')).toEqual(['build'])
})
