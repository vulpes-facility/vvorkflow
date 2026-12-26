import { describe, expect, it } from 'vitest'
import { clickOpen, isMenuKey } from '../src/pages/workbench/model/row-open.ts'

// The opens of a row of a file in a side bar view
// (docs/architecture/workbench.md, "Tabs").

describe('clickOpen', () => {
  it('opens a preview on a click, also on each click of a double-click', () => {
    expect(clickOpen({ altKey: false, detail: 1 })).toBe('preview')
    expect(clickOpen({ altKey: false, detail: 2 })).toBe('preview')
    // Enter on a button sends a click with no count.
    expect(clickOpen({ altKey: false, detail: 0 })).toBe('preview')
  })

  it('opens to the side on a click with Alt, and once for a double-click', () => {
    expect(clickOpen({ altKey: true, detail: 1 })).toBe('side')
    expect(clickOpen({ altKey: true, detail: 2 })).toBeUndefined()
  })
})

describe('isMenuKey', () => {
  it('takes the Menu key and Shift+F10, not F10 alone', () => {
    expect(isMenuKey({ key: 'ContextMenu', shiftKey: false })).toBe(true)
    expect(isMenuKey({ key: 'F10', shiftKey: true })).toBe(true)
    expect(isMenuKey({ key: 'F10', shiftKey: false })).toBe(false)
    expect(isMenuKey({ key: 'Enter', shiftKey: true })).toBe(false)
  })
})
