import { describe, expect, test } from 'vitest'
import {
  firstNotice,
  PanelNotices,
  type Notice,
} from '../src/pages/workbench/model/notices'

const notice = (message: string, level: Notice['level']): Notice => ({
  message,
  level,
})

describe('the order of the notices', () => {
  test('a notice that can lose edits comes first, then an action, then a state', () => {
    const state = notice('Changed on the disk', 'state')
    const action = notice('New window failed', 'action')
    const edits = notice('Backup failed', 'edits')
    expect(firstNotice([state, undefined, action, edits])).toBe(edits)
    expect(firstNotice([state, action])).toBe(action)
    expect(firstNotice([undefined, state])).toBe(state)
    expect(firstNotice([])).toBeUndefined()
  })

  test('the list keeps the order inside a level', () => {
    const first = notice('Save failed', 'edits')
    const second = notice('Backup failed', 'edits')
    expect(firstNotice([first, second])).toBe(first)
  })
})

describe('the notices of the panels', () => {
  test('a panel keeps the same list until it changes, and none when it has none', () => {
    const panels = new PanelNotices()
    let calls = 0
    panels.subscribe(() => calls++)
    const list = [notice('Changed on the disk', 'state')]
    panels.set('a', list)
    expect(panels.get('a')).toBe(list)
    expect(panels.get('b')).toBe(panels.get(undefined))
    expect(panels.get('b')).toEqual([])
    panels.set('b', [])
    expect(calls).toBe(1)
    panels.set('a', [])
    expect(panels.get('a')).toEqual([])
    expect(calls).toBe(2)
  })
})
