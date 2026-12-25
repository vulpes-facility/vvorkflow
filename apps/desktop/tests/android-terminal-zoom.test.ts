import { describe, expect, it } from 'vitest'
import {
  TERMINAL_FONT_SIZES,
  zoomTerminal,
  zoomedFontSize,
} from '../src/shared/terminal-font/terminal-font'
import { pinchStep, pinchZoom } from '../src/pages/android/ui/terminal-pinch'

// The pinch of the Android terminal (docs/architecture/android.md,
// "Terminals and recovery").

describe('the step of a pinch', () => {
  it('takes a step when the fingers move 10 % apart or together since the last step', () => {
    expect(pinchStep(100, 100)).toBeUndefined()
    expect(pinchStep(100, 110)).toBeUndefined()
    expect(pinchStep(100, 110.5)).toBe(1)
    expect(pinchStep(100, 90)).toBeUndefined()
    expect(pinchStep(100, 89.5)).toBe(-1)
    // Fingers at the same point have no scale yet.
    expect(pinchStep(0, 40)).toBeUndefined()
  })
})

/** A terminal host that keeps its listeners, and fingers on it. */
function host() {
  const inside = {}
  const listeners = new Map<string, (event: TouchEvent) => void>()
  const element = {
    addEventListener: (type: string, listener: (event: TouchEvent) => void) =>
      listeners.set(type, listener),
    contains: (target: unknown) => target === inside,
  } as unknown as HTMLElement
  const steps: number[] = []
  const pinch = new AbortController()
  pinchZoom(element, (step) => steps.push(step), pinch.signal)
  /** Sends a touch event with fingers at these x positions; answers whether
   * it went on to the other listeners and kept its default. */
  const send = (type: string, ...xs: number[]) => {
    let stopped = false
    let prevented = false
    listeners.get(type)!({
      touches: xs.map((x) => ({ target: inside, clientX: x, clientY: 0 })),
      cancelable: true,
      stopPropagation: () => (stopped = true),
      preventDefault: () => (prevented = true),
    } as unknown as TouchEvent)
    return { passed: !stopped, prevented }
  }
  return { send, steps }
}

describe('a pinch on the terminal', () => {
  it('turns two fingers into steps, and keeps their moves from the scroll until the last finger lifts', () => {
    const { send, steps } = host()
    // One finger scrolls the output.
    send('touchstart', 0)
    expect(send('touchmove', 5)).toEqual({ passed: true, prevented: false })
    send('touchstart', 0, 100)
    expect(send('touchmove', 0, 105)).toEqual({
      passed: false,
      prevented: true,
    })
    expect(steps).toEqual([])
    // Each 10 % from the last step takes one step, in or out.
    send('touchmove', 0, 111)
    send('touchmove', 0, 123)
    send('touchmove', 0, 110)
    expect(steps).toEqual([1, 1, -1])
    // The finger that stays does not scroll until it lifts too.
    send('touchend', 0)
    expect(send('touchmove', 40).passed).toBe(false)
    send('touchend')
    expect(send('touchmove', 60).passed).toBe(true)
    expect(steps).toEqual([1, 1, -1])
  })

  it('counts again from the fingers that touch after a finger lifts or joins', () => {
    const { send, steps } = host()
    send('touchstart', 0, 100)
    send('touchstart', 0, 100, 300)
    // A third finger does not move the first two, so no step.
    send('touchmove', 0, 105, 400)
    send('touchend', 0, 105)
    send('touchmove', 0, 112)
    expect(steps).toEqual([])
    send('touchmove', 0, 116)
    expect(steps).toEqual([1])
  })

  it('stays within the font sizes of the terminals', () => {
    const { send, steps } = host()
    send('touchstart', 0, 100)
    for (let to = 100; to < 100_000; to *= 1.2) send('touchmove', 0, to)
    const base = 13
    const delta = steps.reduce<number>(
      (delta, step) => zoomTerminal(base, delta, step as 1 | -1),
      0,
    )
    expect(zoomedFontSize(base, delta)).toBe(TERMINAL_FONT_SIZES.max)
    expect(zoomedFontSize(base, zoomTerminal(base, delta, -1))).toBe(
      TERMINAL_FONT_SIZES.max - 1,
    )
  })
})
