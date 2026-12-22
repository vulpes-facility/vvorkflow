import { describe, expect, it } from 'vitest'
import {
  adjacentTab,
  movedIndex,
} from '../src/pages/workbench/model/tab-order.ts'

// Next tab, Previous tab, Move tab left and Move tab right
// (docs/architecture/workbench.md, "Tabs"): the order of the tab strip. The
// steps wrap at both ends, as in Windows Terminal; the moves stop there.

const strip = ['zsh', 'README.md', 'claude', 'Settings']

describe('adjacentTab', () => {
  it('moves in the order of the tab strip', () => {
    expect(adjacentTab(strip, 'zsh', 1)).toBe('README.md')
    expect(adjacentTab(strip, 'README.md', 1)).toBe('claude')
    expect(adjacentTab(strip, 'claude', -1)).toBe('README.md')
    expect(adjacentTab(strip, 'README.md', -1)).toBe('zsh')
  })

  it('wraps from the last tab to the first, and from the first to the last', () => {
    expect(adjacentTab(strip, 'Settings', 1)).toBe('zsh')
    expect(adjacentTab(strip, 'zsh', -1)).toBe('Settings')
  })

  it('keeps the one tab of a strip', () => {
    expect(adjacentTab(['zsh'], 'zsh', 1)).toBe('zsh')
    expect(adjacentTab(['zsh'], 'zsh', -1)).toBe('zsh')
  })

  it('starts at an end of the strip when no tab of it is active', () => {
    expect(adjacentTab(strip, undefined, 1)).toBe('zsh')
    expect(adjacentTab(strip, undefined, -1)).toBe('Settings')
    expect(adjacentTab(strip, 'closed', 1)).toBe('zsh')
  })

  it('finds no tab in an empty strip', () => {
    expect(adjacentTab([], undefined, 1)).toBeUndefined()
  })
})

describe('movedIndex', () => {
  it('moves a tab one place to the left or the right in the strip', () => {
    expect(movedIndex(strip, 'README.md', 1)).toBe(2)
    expect(movedIndex(strip, 'README.md', -1)).toBe(0)
    expect(movedIndex(strip, 'claude', 1)).toBe(3)
  })

  it('stops at the ends of the strip, with no wrap', () => {
    expect(movedIndex(strip, 'zsh', -1)).toBeUndefined()
    expect(movedIndex(strip, 'Settings', 1)).toBeUndefined()
    expect(movedIndex(['zsh'], 'zsh', 1)).toBeUndefined()
  })

  it('moves no tab that is not in the strip', () => {
    expect(movedIndex(strip, 'closed', 1)).toBeUndefined()
    expect(movedIndex([], 'zsh', -1)).toBeUndefined()
  })
})
