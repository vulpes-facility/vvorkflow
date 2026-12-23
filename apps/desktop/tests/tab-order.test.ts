import { describe, expect, it } from 'vitest'
import {
  adjacentTab,
  closingTabs,
  movedIndex,
  pinnedFirst,
  placedIndex,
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

// Pinned tabs (docs/architecture/workbench.md, "Tabs"): the start of the
// strip, which a move and a batch close keep.
const pins = new Set(['README.md', 'zsh'])
const pinned = (tab: string) => pins.has(tab)
const kept = ['README.md', 'zsh', 'a.ts', 'b.ts', 'claude']

describe('pinned tabs', () => {
  it('moves a tab only on its side of the pinned tabs', () => {
    expect(movedIndex(kept, 'zsh', -1, pinned)).toBe(0)
    expect(movedIndex(kept, 'zsh', 1, pinned)).toBeUndefined()
    expect(movedIndex(kept, 'a.ts', -1, pinned)).toBeUndefined()
    expect(movedIndex(kept, 'a.ts', 1, pinned)).toBe(3)
  })

  it('places a pinned tab at the end of the pinned tabs, and another tab after them', () => {
    // A pin of b.ts: it moves next to the pinned tabs.
    const pinning = (tab: string) => pinned(tab) || tab === 'b.ts'
    expect(placedIndex(kept, 'b.ts', pinning)).toBe(2)
    // An unpin of README.md: the first place after the pinned tabs.
    const unpinning = (tab: string) => tab === 'zsh'
    expect(placedIndex(kept, 'README.md', unpinning)).toBe(1)
    // A tab that a drop put among the pinned tabs goes after them.
    expect(placedIndex(['README.md', 'c.ts', 'zsh'], 'c.ts', pinned)).toBe(2)
    expect(placedIndex(kept, 'claude', pinned)).toBe(4)
  })

  it('puts the pinned tabs first and keeps the order of each side', () => {
    expect(pinnedFirst(['a.ts', 'zsh', 'b.ts', 'README.md'], pinned)).toEqual([
      'zsh',
      'README.md',
      'a.ts',
      'b.ts',
    ])
  })

  it('closes no pinned tab, and no tab with edits or terminal in Close saved', () => {
    const options = { pinned, saved: (tab: string) => tab !== 'b.ts' }
    expect(closingTabs('others', kept, 'a.ts', options)).toEqual([
      'b.ts',
      'claude',
    ])
    expect(closingTabs('right', kept, 'a.ts', options)).toEqual([
      'b.ts',
      'claude',
    ])
    expect(closingTabs('right', kept, 'README.md', options)).toEqual([
      'a.ts',
      'b.ts',
      'claude',
    ])
    expect(closingTabs('saved', kept, 'a.ts', options)).toEqual([
      'a.ts',
      'claude',
    ])
    expect(closingTabs('all', kept, 'zsh', options)).toEqual([
      'a.ts',
      'b.ts',
      'claude',
    ])
  })
})
