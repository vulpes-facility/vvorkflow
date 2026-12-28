import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  TEXT_SIZES,
  textSize,
  zoomText,
} from '../src/shared/text-size/text-size'
import { pinchStep, pinchZoom } from '../src/pages/android/ui/pinch-zoom'
import { caretGuard } from '../src/pages/android/model/settle'

// The pinch and the saved zooms of Android (docs/architecture/android.md,
// "Text size").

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
      (delta, step) => zoomText(base, delta, step as 1 | -1),
      0,
    )
    expect(textSize(base, delta)).toBe(TEXT_SIZES.max)
    expect(textSize(base, zoomText(base, delta, -1))).toBe(TEXT_SIZES.max - 1)
  })
})

describe('the saved zooms of the device', () => {
  let stored: Map<string, string>
  beforeEach(() => {
    stored = new Map()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    })
    // Each test starts the zooms of the page again.
    vi.resetModules()
  })
  afterEach(() => vi.unstubAllGlobals())
  async function model() {
    const { androidSettings } =
      await import('../src/pages/android/api/settings-storage')
    const { zoomView } = await import('../src/pages/android/model/text-zoom')
    return {
      ...androidSettings,
      zoomView: zoomView.bind(null, androidSettings),
    }
  }

  it('shares both zooms with Settings and publishes only real changes', async () => {
    stored.set('vvorkflow.terminal.zoom', '2')
    const { zoomView, snapshot, subscribe, update, reset } = await model()
    expect(snapshot()).toMatchObject({ terminalZoom: 2, textZoom: 0 })
    const changes = vi.fn()
    const stop = subscribe(changes)
    zoomView('textZoom', 16, 1)
    expect(changes).toHaveBeenCalledOnce()
    expect(stored.get('vvorkflow.text.zoom')).toBe('1')
    expect(snapshot().terminalZoom).toBe(2)
    expect(stored.has('vvorkflow.android.settings')).toBe(false)
    // Reset removes the saved zoom, and a step at the limit changes nothing.
    zoomView('textZoom', 16, 0)
    expect(stored.has('vvorkflow.text.zoom')).toBe(false)
    zoomView('terminalZoom', 46, 1)
    expect(snapshot().terminalZoom).toBe(2)
    expect(changes).toHaveBeenCalledTimes(2)
    update({ terminalZoom: 4 })
    zoomView('terminalZoom', 13, -1)
    zoomView('terminalZoom', 13, -1)
    expect(stored.get('vvorkflow.terminal.zoom')).toBe('2')
    reset()
    expect(snapshot().terminalZoom).toBe(0)
    expect(stored.size).toBe(0)
    stop()
    zoomView('textZoom', 16, -1)
    expect(changes).toHaveBeenCalledTimes(6)
  })

  it('reads a saved zoom that is not a whole number as no zoom', async () => {
    stored.set('vvorkflow.text.zoom', '1.5')
    stored.set('vvorkflow.terminal.zoom', 'large')
    const { snapshot } = await model()
    expect(snapshot()).toMatchObject({ terminalZoom: 0, textZoom: 0 })
  })

  it('takes the next step from the visible size even after an out-of-range value', async () => {
    stored.set('vvorkflow.text.zoom', '-90')
    stored.set('vvorkflow.terminal.zoom', '99')
    const { snapshot, zoomView } = await model()
    zoomView('textZoom', 16, 1)
    zoomView('terminalZoom', 13, -1)
    expect(snapshot().textZoom + 16).toBe(TEXT_SIZES.min + 1)
    expect(snapshot().terminalZoom + 13).toBe(TEXT_SIZES.max - 1)
  })

  it('still zooms the open views when the WebView keeps no storage', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
      removeItem: () => {
        throw new Error('denied')
      },
    })
    const { snapshot, zoomView } = await model()
    zoomView('textZoom', 16, 1)
    expect(snapshot().textZoom).toBe(1)
  })
})

/** Frames that run only when the test asks, as `requestAnimationFrame` would. */
function frames() {
  let queue: (() => void)[] = []
  return {
    frame: (run: () => void) => void queue.push(run),
    next() {
      const now = queue
      queue = []
      for (const run of now) run()
    },
  }
}

/**
 * A measure of the editor, in the order of CodeMirror: the checks of the
 * caret write their results before the update listener sees the new size.
 */
function measure(
  caret: ReturnType<typeof caretGuard>,
  size: string,
  ...checks: [shown: boolean, at: string][]
) {
  for (const [shown, at] of checks) caret.checked(shown, at)
  return caret.sized(size)
}

describe('the caret check around a new text size', () => {
  it('counts a scroll of the user in the frames of a new size when they end', () => {
    const time = frames()
    const caret = caretGuard(time.frame)
    expect(measure(caret, '24:500')).toBe(false)
    expect(measure(caret, '30:500')).toBe(true)
    time.next()
    // The user scrolls the caret away while the text settles.
    measure(caret, '30:500', [false, '30:500'])
    expect(caret.shown).toBe(true)
    time.next()
    // The next size does not bring the caret back.
    expect(caret.shown).toBe(false)
    expect(measure(caret, '31.5:500')).toBe(true)
    expect(caret.shown).toBe(false)
  })

  it('does not count a check that measured the next size before the editor took it', () => {
    const time = frames()
    const caret = caretGuard(time.frame)
    measure(caret, '24:500')
    measure(caret, '25.5:500')
    time.next()
    time.next()
    // The next font grows the text past the caret, and a check reads it in
    // the measure that finds the new size.
    expect(measure(caret, '27:500', [false, '27:500'])).toBe(true)
    expect(caret.shown).toBe(true)
  })

  it('drops a check of an earlier size when the size changes again', () => {
    const time = frames()
    const caret = caretGuard(time.frame)
    measure(caret, '24:500')
    measure(caret, '25.5:500')
    // The text grows past the caret before the editor scrolls to it.
    measure(caret, '25.5:500', [false, '25.5:500'])
    time.next()
    measure(caret, '27:500')
    expect(caret.shown).toBe(true)
    time.next()
    time.next()
    time.next()
    expect(caret.shown).toBe(true)
  })

  it('counts a check of the last size only when the frames of that size end', () => {
    const time = frames()
    const caret = caretGuard(time.frame)
    measure(caret, '24:500')
    measure(caret, '25.5:500')
    time.next()
    measure(caret, '27:500', [false, '27:500'])
    measure(caret, '27:500', [false, '27:500'])
    // The frames of the size before end here, and do not count the check.
    time.next()
    expect(caret.shown).toBe(true)
    time.next()
    expect(caret.shown).toBe(false)
    measure(caret, '27:500', [true, '27:500'])
    expect(caret.shown).toBe(true)
  })

  it('keeps a caret in view through the steps of a pinch', () => {
    const time = frames()
    const caret = caretGuard(time.frame)
    measure(caret, '24:500')
    expect(measure(caret, '25.5:500', [false, '25.5:500'])).toBe(true)
    time.next()
    for (let font = 18; font <= 27; font++) {
      const size = `${font * 1.5}:500`
      const before = `${(font - 1) * 1.5}:500`
      // The text grew past the caret before the editor scrolled to it, and
      // the next font grows it again in the measure that finds it.
      expect(measure(caret, size, [false, before], [false, size])).toBe(true)
      expect(caret.shown).toBe(true)
      time.next()
    }
    // The editor scrolls the caret into view after the last step.
    measure(caret, '40.5:500', [true, '40.5:500'])
    time.next()
    time.next()
    expect(caret.shown).toBe(true)
  })
})
