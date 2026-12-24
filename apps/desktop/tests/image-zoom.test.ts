import { describe, expect, it } from 'vitest'
import {
  fitScale,
  imageWheelZoom,
  stepScale,
  wheelScale,
  zoomKeyAction,
  ZOOM_STEPS,
} from '../src/pages/workbench/model/image-zoom.ts'

describe('fitScale', () => {
  it('shrinks a large image to the view', () => {
    expect(
      fitScale({ width: 800, height: 400 }, { width: 400, height: 400 }),
    ).toBe(0.5)
    expect(
      fitScale({ width: 400, height: 800 }, { width: 400, height: 200 }),
    ).toBe(0.25)
  })
  it('does not enlarge a small image', () => {
    expect(
      fitScale({ width: 64, height: 64 }, { width: 800, height: 600 }),
    ).toBe(1)
  })
  it('keeps the actual size for an image with no size', () => {
    expect(fitScale({ width: 0, height: 0 }, { width: 800, height: 600 })).toBe(
      1,
    )
  })
})

describe('stepScale', () => {
  it('steps to the next scale in and out', () => {
    expect(stepScale(1, 'in')).toBe(1.5)
    expect(stepScale(1, 'out')).toBe(0.75)
  })
  it('steps from a scale between two steps', () => {
    expect(stepScale(0.37, 'in')).toBe(0.5)
    expect(stepScale(0.37, 'out')).toBe(0.25)
  })
  it('stops at the ends', () => {
    expect(stepScale(ZOOM_STEPS[0], 'out')).toBe(ZOOM_STEPS[0])
    expect(stepScale(16, 'in')).toBe(16)
  })
})

describe('zoomKeyAction', () => {
  const key = (name: string, extra = {}) => ({
    key: name,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...extra,
  })
  it('maps the keys', () => {
    expect(zoomKeyAction(key('+'))).toBe('in')
    expect(zoomKeyAction(key('='))).toBe('in')
    expect(zoomKeyAction(key('-'))).toBe('out')
    expect(zoomKeyAction(key('0'))).toBe('reset')
    expect(zoomKeyAction(key('a'))).toBeUndefined()
  })
  it('leaves the shortcuts of the window alone', () => {
    expect(zoomKeyAction(key('+', { ctrlKey: true }))).toBeUndefined()
    expect(zoomKeyAction(key('0', { metaKey: true }))).toBeUndefined()
  })
})

describe('imageWheelZoom', () => {
  const wheel = (keys: { ctrlKey?: boolean; altKey?: boolean }) => ({
    deltaY: -100,
    wheelDeltaY: 120,
    ctrlKey: false,
    altKey: false,
    ...keys,
  })
  it('zooms with Ctrl, and with Option on macOS, as the image preview of VS Code', () => {
    expect(imageWheelZoom(wheel({ ctrlKey: true }), false)).toEqual({ step: 1 })
    expect(imageWheelZoom(wheel({ ctrlKey: true }), true)).toEqual({ step: 1 })
    expect(imageWheelZoom(wheel({ altKey: true }), true)).toEqual({ step: 1 })
  })
  it('leaves the other wheel events to the scroll', () => {
    expect(imageWheelZoom(wheel({}), false)).toBeUndefined()
    expect(imageWheelZoom(wheel({}), true)).toBeUndefined()
    expect(imageWheelZoom(wheel({ altKey: true }), false)).toBeUndefined()
  })
  it('takes a touchpad pinch, which Chromium gives with Ctrl, on each system', () => {
    const pinch = {
      deltaY: -100 * Math.log(1.05),
      wheelDeltaY: 120,
      ctrlKey: true,
      altKey: false,
    }
    for (const mac of [false, true]) {
      const zoom = imageWheelZoom(pinch, mac)
      expect(zoom && 'scale' in zoom && zoom.scale).toBeCloseTo(1.05)
    }
  })
})

describe('wheelScale', () => {
  it('takes one step for a notch', () => {
    expect(wheelScale(1, { step: 1 })).toBe(1.5)
    expect(wheelScale(1, { step: -1 })).toBe(0.75)
  })
  it('scales by a pinch, from the first step to the last', () => {
    expect(wheelScale(1, { scale: 1.05 })).toBeCloseTo(1.05)
    expect(wheelScale(0.37, { scale: 1 / 1.05 })).toBeCloseTo(0.37 / 1.05)
    expect(wheelScale(16, { scale: 1.25 })).toBe(16)
    expect(wheelScale(ZOOM_STEPS[0], { scale: 0.8 })).toBe(ZOOM_STEPS[0])
  })
})
