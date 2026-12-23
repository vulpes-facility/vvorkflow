import { describe, expect, it } from 'vitest'
import {
  TERMINAL_FONT_SIZES,
  wheelStep,
  zoomedFontSize,
  zoomTerminal,
} from '../src/pages/workbench/model/zoom.ts'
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

  it('takes one step for each notch of a mouse wheel, and none for a touchpad', () => {
    expect(wheelStep(-100)).toBe(1)
    expect(wheelStep(100)).toBe(-1)
    expect(wheelStep(-3)).toBe(1)
    expect(wheelStep(-2.5)).toBeUndefined()
    expect(wheelStep(0)).toBeUndefined()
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
