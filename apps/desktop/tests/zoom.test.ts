import { describe, expect, it } from 'vitest'
import {
  wheelStep,
  wheelZoom,
  windowZoomFactor,
  windowZoomLabel,
  zoomWindow,
} from '../src/pages/workbench/model/zoom.ts'
import {
  TERMINAL_FONT_SIZES,
  zoomedFontSize,
  zoomTerminal,
} from '../src/shared/terminal-font/terminal-font.ts'
import { formatShortcut, shortcutKeys } from '../src/shared/lib/shortcut.ts'

// The zoom of a terminal (docs/architecture/terminals.md, "Zoom").

describe('the zoom of a terminal', () => {
  it('steps one pixel from the font size of the settings, and resets to it', () => {
    expect(zoomedFontSize(13, 0)).toBe(13)
    let delta = zoomTerminal(13, 0, 1)
    expect(delta).toBe(1)
    expect(zoomedFontSize(13, delta)).toBe(14)
    delta = zoomTerminal(13, delta, -1)
    delta = zoomTerminal(13, delta, -1)
    expect(zoomedFontSize(13, delta)).toBe(12)
    expect(zoomTerminal(13, delta, 0)).toBe(0)
  })

  it('stays within 8 and 48 pixels, so that a step back always shows', () => {
    const { min, max } = TERMINAL_FONT_SIZES
    let delta = 0
    for (let step = 0; step < 100; step++) delta = zoomTerminal(13, delta, 1)
    expect(zoomedFontSize(13, delta)).toBe(max)
    expect(zoomedFontSize(13, zoomTerminal(13, delta, -1))).toBe(max - 1)
    for (let step = 0; step < 100; step++) delta = zoomTerminal(13, delta, -1)
    expect(zoomedFontSize(13, delta)).toBe(min)
    expect(zoomedFontSize(13, zoomTerminal(13, delta, 1))).toBe(min + 1)
  })

  it('keeps its steps when the setting changes, within the same sizes', () => {
    expect(zoomedFontSize(20, 2)).toBe(22)
    expect(zoomedFontSize(32, 20)).toBe(48)
  })

  it('takes one step for each wheel event, as Windows Terminal, and none for a touchpad pinch', () => {
    // Chromium: a notch of 3 lines at a page zoom of 1 and 1.2, and of 1 line.
    for (const zoom of [1, 1.2, 1 / 1.2 ** 4, 1.2 ** 5]) {
      const ticks = Math.trunc(120 / zoom)
      expect(wheelStep({ deltaY: -100 / zoom, wheelDeltaY: ticks })).toBe(1)
      expect(wheelStep({ deltaY: 100 / zoom, wheelDeltaY: -ticks })).toBe(-1)
      expect(wheelStep({ deltaY: -100 / 3 / zoom, wheelDeltaY: ticks })).toBe(1)
      // A pinch update of 1.05 and of 1.25: 100 × ln(scale) for a tick.
      for (const scale of [1.05, 1.25]) {
        const deltaY = (-100 * Math.log(scale)) / zoom
        expect(wheelStep({ deltaY, wheelDeltaY: ticks }), `${zoom}`).toBe(
          undefined,
        )
      }
    }
    // Windows scrolls one screen at a time with a delta of one page.
    expect(wheelStep({ deltaY: -1, deltaMode: 2, wheelDeltaY: 120 })).toBe(1)
    expect(wheelStep({ deltaY: 1, deltaMode: 2, wheelDeltaY: -120 })).toBe(-1)
    // A wheel of a high resolution gives a part of a notch in each event.
    expect(wheelStep({ deltaY: -25, wheelDeltaY: 30 })).toBe(1)
    expect(wheelStep({ deltaY: 0, wheelDeltaY: 0 })).toBeUndefined()
    expect(wheelStep({ deltaY: -100 })).toBe(1)
  })

  it('gives a touchpad pinch its own scale at each zoom of the page', () => {
    for (const zoom of [1, 1.2, 1 / 1.2 ** 4, 1.2 ** 5]) {
      const ticks = Math.trunc(120 / zoom)
      // 100 × ln(scale) for a tick, in or out.
      for (const scale of [1.05, 1.25, 1 / 1.05]) {
        const deltaY = (-100 * Math.log(scale)) / zoom
        const wheelDeltaY = scale > 1 ? ticks : -ticks
        const pinch = wheelZoom({ deltaY, wheelDeltaY })
        expect(pinch && 'scale' in pinch, `${zoom} ${scale}`).toBe(true)
        if (pinch && 'scale' in pinch) expect(pinch.scale).toBeCloseTo(scale, 2)
      }
      expect(wheelZoom({ deltaY: -100 / zoom, wheelDeltaY: ticks })).toEqual({
        step: 1,
      })
    }
    expect(wheelZoom({ deltaY: 0, wheelDeltaY: 120 })).toBeUndefined()
  })
})

describe('the zoom of the windows', () => {
  it('steps by a factor of 1.2 from -4 to 5, and resets to 0', () => {
    expect(zoomWindow(0, 1)).toBe(1)
    expect(zoomWindow(5, 1)).toBe(5)
    expect(zoomWindow(-4, -1)).toBe(-4)
    expect(zoomWindow(3, 0)).toBe(0)
    expect(windowZoomFactor(1)).toBeCloseTo(1.2)
    expect([-4, -1, 1, 2, 5].map(windowZoomLabel)).toEqual([
      '48%',
      '83%',
      '120%',
      '144%',
      '249%',
    ])
  })
})

describe('the key Plus', () => {
  it('shows as +', () => {
    expect(shortcutKeys('ctrl+Plus', 'windows')).toEqual(['Ctrl', '+'])
    expect(formatShortcut('ctrl+shift+Plus', 'linux')).toBe('Ctrl+Shift++')
    expect(formatShortcut('cmd+Plus', 'macos')).toBe('⌘+')
    expect(formatShortcut('ctrl+=', 'windows')).toBe('Ctrl+=')
  })
})
