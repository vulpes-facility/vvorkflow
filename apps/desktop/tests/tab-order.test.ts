import { describe, expect, it } from 'vitest'
import { adjacentTab } from '../src/pages/workbench/model/tab-order.ts'

// Next tab and Previous tab (docs/architecture/workbench.md, "Tabs"): the
// order of the tab strip, which wraps at both ends, as in Windows Terminal.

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
