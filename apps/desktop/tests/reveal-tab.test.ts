import { describe, expect, it } from 'vitest'
import { revealOffset } from '../src/pages/workbench/model/reveal-tab.ts'

// The active tab of a group stays in its row (docs/conventions/design.md,
// "Editor tabs", rule 5).

describe('the scroll that reveals a tab', () => {
  const view = { start: 100, size: 300 }

  it('keeps the scroll when the tab shows whole', () => {
    expect(revealOffset({ start: 150, size: 100 }, view)).toBe(100)
    expect(revealOffset({ start: 100, size: 300 - 1 }, view)).toBe(100)
  })

  it('moves the least: a tab cut at the end ends at the end of the row', () => {
    // A row that narrows from 2160 to 320 px keeps a tab at 650 to 760.
    expect(revealOffset({ start: 650, size: 110 }, view)).toBe(460)
  })

  it('starts a tab cut at the start of the row at its start', () => {
    expect(revealOffset({ start: 40, size: 100 }, view)).toBe(40)
  })

  it('starts a tab as wide as the row, or wider, at its start', () => {
    expect(revealOffset({ start: 500, size: 300 }, view)).toBe(500)
    expect(revealOffset({ start: 500, size: 420 }, view)).toBe(500)
  })
})
