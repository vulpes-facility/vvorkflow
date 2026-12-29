import { describe, expect, test } from 'vitest'
import {
  firstNotice,
  NoticeHistory,
  PanelNotices,
  stateNotices,
  type Notice,
} from '../src/pages/workbench/model/notices'

const notice = (message: string, level: Notice['level']): Notice => ({
  source: 'Workspace',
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

describe('the notices of a window', () => {
  test('the latest 100 stay in this window, newest first, without the actions', () => {
    const history = new NoticeHistory()
    const other = new NoticeHistory()
    let changes = 0
    const unsubscribe = history.subscribe(() => changes++)
    const action = {
      ...notice('Saved', 'action'),
      retry: () => {},
      dismiss: () => {},
    }
    history.add(action)
    const first = history.current(action)
    expect(first).not.toHaveProperty('retry')
    expect(first).not.toHaveProperty('dismiss')
    expect(first.time).toBeGreaterThan(0)
    unsubscribe()
    for (let i = 1; i <= 100; i++) history.add(notice(String(i), 'action'))
    expect(history.read()).toHaveLength(100)
    expect(history.read()[0]?.message).toBe('100')
    expect(history.read().at(-1)?.message).toBe('1')
    expect(history.read()).toBe(history.read())
    expect(changes).toBe(1)
    expect(other.read()).toEqual([])
    // The status bar can still open a persistent notice after it left the list.
    expect(history.current(action).id).toBeGreaterThan(first.id)
    expect(history.read()).toHaveLength(100)
    expect(history.current(action)).toBe(history.read()[0])
  })

  test('remove selects one occurrence and clear affects only this window', () => {
    const history = new NoticeHistory()
    const other = new NoticeHistory()
    const failure = notice('Save refused', 'action')
    other.add(failure)
    history.add(failure)
    const first = history.current(failure)
    history.add({ ...failure })
    const second = history.read()[0]!
    let changes = 0
    history.subscribe(() => changes++)
    history.remove(second.id)
    expect(history.read()).toEqual([first])
    expect(changes).toBe(1)
    history.remove(second.id)
    history.clear()
    history.clear()
    expect(history.read()).toEqual([])
    expect(changes).toBe(2)
    expect(other.read()).toHaveLength(1)
    history.add(failure)
    expect(history.current(failure).id).toBeGreaterThan(second.id)
  })

  test('a removed live state stays out until selected or reported again', () => {
    const history = new NoticeHistory()
    const panels = new PanelNotices(history)
    const failure = notice('Save refused', 'edits')
    panels.set('a', [failure])
    const first = history.current(failure)
    history.remove(first.id)
    const redraw = { ...failure }
    panels.set('a', [redraw])
    expect(history.read()).toEqual([])
    expect(panels.get('a')).toEqual([redraw])
    const selected = history.current(redraw)
    expect(selected.id).toBeGreaterThan(first.id)
    expect(history.current(redraw)).toBe(selected)
    expect(history.read()).toEqual([selected])
    history.clear()
    panels.set('a', [{ ...failure }])
    expect(history.read()).toEqual([])
    panels.set('a', [])
    panels.set('a', [{ ...failure }])
    expect(history.read()).toHaveLength(1)
    expect(history.read()[0]!.id).toBeGreaterThan(selected.id)
  })

  test('a panel records each new state once, including on a hidden tab', () => {
    const history = new NoticeHistory()
    const panels = new PanelNotices(history)
    const failure = notice('Save refused', 'edits')
    const info = { ...notice('Changed', 'state'), tone: 'info' as const }
    panels.set('a', [failure])
    const persistent = { ...failure }
    panels.set('a', [persistent, info])
    panels.set('b', [{ ...failure }])
    panels.set('b', [])
    const newest = { ...failure }
    panels.set('b', [newest])
    expect(history.current(persistent)).toBe(history.read()[3])
    expect(history.current(newest)).toBe(history.read()[0])
    expect(history.read().map(({ message }) => message)).toEqual([
      'Save refused',
      'Save refused',
      'Changed',
      'Save refused',
    ])
    expect(history.read()[2]?.tone).toBe('info')
  })
})

describe('the state notices of the window', () => {
  test('tell nothing while the connection has no problem', () => {
    expect(stateNotices({})).toEqual([])
  })

  test('keep the order of the status bar: the engine, the other engines, the devices, the workspace and the terminals', () => {
    const retry = () => {}
    const offline = notice('build · Engine did not answer', 'state')
    const paired = notice('A paired device has no key', 'state')
    const states = stateNotices(
      {
        terminalProblem: 'Terminal lost',
        syncProblem: { message: 'Workspace file changed', tone: 'info' },
        refused: { message: 'Another protocol', retry },
        reconnecting: true,
        baseProblem: 'Base engine stopped',
      },
      offline,
      paired,
    )
    expect(states.map((state) => state.message)).toEqual([
      'Base engine stopped',
      'Reconnecting…',
      'Another protocol',
      'build · Engine did not answer',
      'A paired device has no key',
      'Workspace file changed',
      'Terminal lost',
    ])
    expect(states.every((state) => state.level === 'state')).toBe(true)
    expect(states.map((state) => state.source)).toEqual([
      'Engine',
      'Engine',
      'Engine',
      'Workspace',
      'Workspace',
      'Workspace',
      'Terminal',
    ])
    expect(states[1]?.tone).toBe('info')
    expect(states[2]?.retry).toBe(retry)
    expect(states[5]?.tone).toBe('info')
  })
})
