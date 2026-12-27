import { describe, expect, it, vi } from 'vitest'
import { windowFocusEvent } from '../src/shared/api/window'
import { terminalFit, watchTerminalFocus } from '../src/shared/ui/terminal-fit'

describe('a terminal of a shared session', () => {
  it('reclaims the fit on terminal or window focus and on a return to the page', () => {
    const resize = vi.fn()
    const grid = terminalFit({ resize }, () => true)
    grid.measure(80, 24, 640, 480)
    const input = new EventTarget()
    const window = new EventTarget()
    const page = Object.assign(new EventTarget(), {
      defaultView: window,
      hidden: false,
    })
    const controller = new AbortController()
    watchTerminalFocus(input, page, grid.activate, controller.signal)
    for (const [target, event] of [
      [input, 'focus'],
      [window, 'focus'],
      [window, windowFocusEvent],
      [page, 'visibilitychange'],
    ] as const) {
      resize.mockClear()
      grid.reported(120, 40)
      target.dispatchEvent(new Event(event))
      grid.reported(80, 24)
      target.dispatchEvent(new Event(event))
      expect(resize).toHaveBeenCalledTimes(1)
    }
    resize.mockClear()
    grid.reported(120, 40)
    page.hidden = true
    page.dispatchEvent(new Event('visibilitychange'))
    controller.abort()
    input.dispatchEvent(new Event('focus'))
    expect(resize).not.toHaveBeenCalled()
  })

  it('requests its own fit once on a burst of input and waits for the engine', () => {
    const resize = vi.fn()
    const grid = terminalFit({ resize }, () => true)
    grid.measure(80, 24, 640, 480)
    grid.reported(80, 24)
    resize.mockClear()
    grid.activate()
    expect(resize).not.toHaveBeenCalled()
    grid.reported(120, 40)
    grid.measure(80, 24, 640, 480)
    expect(resize).not.toHaveBeenCalled()
    grid.activate()
    grid.activate()
    grid.reported(80, 24)
    grid.activate()
    expect(resize).toHaveBeenCalledExactlyOnceWith(80, 24, {
      width: 640,
      height: 480,
    })
  })

  it('keeps the latest background measurement until the terminal can send', () => {
    let active = true
    const resize = vi.fn()
    const grid = terminalFit({ resize }, () => active)
    grid.measure(80, 24, 640, 480)
    grid.reported(80, 24)
    resize.mockClear()
    active = false
    grid.measure(92, 25, 736, 500)
    grid.reported(120, 40)
    grid.measure(90, 26, 720, 520)
    grid.activate()
    expect(resize).not.toHaveBeenCalled()
    active = true
    grid.activate()
    grid.activate()
    expect(resize).toHaveBeenCalledExactlyOnceWith(90, 26, {
      width: 720,
      height: 520,
    })
  })

  it('sends a change of the pixel size alone', () => {
    const resize = vi.fn()
    const grid = terminalFit({ resize }, () => true)
    grid.measure(80, 24, 640, 480)
    grid.reported(80, 24)
    grid.measure(80, 24, 641, 480)
    expect(resize).toHaveBeenCalledTimes(2)
    expect(resize).toHaveBeenLastCalledWith(80, 24, { width: 641, height: 480 })
  })

  it('lets two clients alternate without answering each other', () => {
    const resize = vi.fn((columns: number, rows: number) => {
      small.reported(columns, rows)
      large.reported(columns, rows)
    })
    const small = terminalFit({ resize }, () => true)
    const large = terminalFit({ resize }, () => true)
    small.measure(80, 24, 640, 480)
    large.measure(120, 40, 960, 800)
    small.activate()
    large.activate()
    large.activate()
    small.activate()
    expect(resize.mock.calls.map(([, rows]) => rows)).toEqual([
      24, 40, 24, 40, 24,
    ])
  })
})
