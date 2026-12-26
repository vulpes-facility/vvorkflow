import { expect, it } from 'vitest'
import { mouseNavigationAction } from '../src/pages/workbench/model/mouse-navigation'

it('routes the two side buttons to the commands of the workbench', () => {
  expect(mouseNavigationAction(3)).toBe('go-back')
  expect(mouseNavigationAction(4)).toBe('go-forward')
})

it.each([-1, 0, 1, 2, 5])('leaves button %i to its control', (button) => {
  expect(mouseNavigationAction(button)).toBeUndefined()
})
