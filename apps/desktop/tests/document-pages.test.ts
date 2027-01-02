import { describe, expect, it } from 'vitest'
import { pageGroup, pageSize } from '@/pages/workbench/ui/file/document-pages'

describe('the pages of a single view', () => {
  it('keeps exact page numbers inside consecutive pairs, including the last single page', () => {
    expect(pageGroup(2, 5, false)).toEqual({ first: 2, step: 1, visible: [2] })
    expect(pageGroup(2, 5, true)).toEqual({
      first: 1,
      step: 2,
      visible: [1, 2],
    })
    expect(pageGroup(3, 5, true).visible).toEqual([3, 4])
    expect(pageGroup(4, 5, true).visible).toEqual([3, 4])
    expect(pageGroup(5, 5, true).visible).toEqual([5])
    expect(pageGroup(1, 1, true).visible).toEqual([1])
  })
  it('limits both canvas axes and total pixels without limiting the zoom', () => {
    for (const count of [1, 2]) {
      for (const height of [10, 250, 840, 1500, 45000]) {
        const frame = pageSize({ width: 600, height }, 8193, 3, count)
        expect(frame.width).toBe(8193)
        expect(frame.height).toBeCloseTo((8193 * height) / 600)
        expect(Math.max(frame.pixelsX, frame.pixelsY)).toBeLessThanOrEqual(8192)
        expect(frame.pixelsX * frame.pixelsY * count).toBeLessThanOrEqual(
          16777216,
        )
      }
    }
    for (const width of [0, -1, NaN, Infinity])
      expect(() => pageSize({ width, height: 12 }, 100, 1, 1)).toThrow()
  })
})
