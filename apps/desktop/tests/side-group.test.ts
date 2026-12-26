import { describe, expect, it } from 'vitest'
import { rightNeighbor } from '../src/pages/workbench/model/side-group.ts'

// Open to the side (docs/architecture/workbench.md, "Tabs"): the next group
// on the right of the active group, or a new group there.

const box = (left: number, right: number, top = 0, bottom = 600) => ({
  left,
  right,
  top,
  bottom,
})

describe('rightNeighbor', () => {
  it('gives the group on the right of the active group', () => {
    expect(
      rightNeighbor(box(0, 400), [
        { group: 'right', box: box(400, 800) },
        { group: 'far', box: box(800, 1200) },
      ]),
    ).toBe('right')
  })

  it('gives none when no group is on the right', () => {
    expect(
      rightNeighbor(box(400, 800), [{ group: 'left', box: box(0, 400) }]),
    ).toBeUndefined()
    expect(rightNeighbor(box(0, 800), [])).toBeUndefined()
  })

  it('takes a group on the right whose edge differs by a part of a pixel', () => {
    expect(
      rightNeighbor(box(0, 400.4), [{ group: 'right', box: box(399.8, 800) }]),
    ).toBe('right')
  })

  it('takes only a group that shares a part of the height of the active group', () => {
    expect(
      rightNeighbor(box(0, 400, 0, 300), [
        { group: 'below', box: box(400, 800, 300, 600) },
      ]),
    ).toBeUndefined()
  })

  it('takes the group whose top is nearest to the top of the active group', () => {
    expect(
      rightNeighbor(box(0, 400, 0, 600), [
        { group: 'lower', box: box(400, 800, 300, 600) },
        { group: 'upper', box: box(400, 800, 0, 300) },
      ]),
    ).toBe('upper')
  })

  it('skips a hidden group, which has no width', () => {
    expect(
      rightNeighbor(box(0, 400), [{ group: 'hidden', box: box(400, 400) }]),
    ).toBeUndefined()
  })
})
