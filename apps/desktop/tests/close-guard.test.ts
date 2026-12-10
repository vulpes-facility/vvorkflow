import type { IDockviewPanel } from 'dockview-react'
import { describe, expect, it } from 'vitest'
import {
  CloseGuard,
  type CloseRequest,
} from '../src/pages/workbench/model/close-guard.ts'

/** A panel that records its close. */
function panel(id: string, closed: string[]) {
  return {
    id,
    api: { close: () => closed.push(id) },
  } as unknown as IDockviewPanel
}

/** A guard that keeps each question for the test to answer. */
function guard() {
  const asked: CloseRequest[] = []
  return { guard: new CloseGuard((request) => asked.push(request)), asked }
}

const saved = (ok: boolean) => ({
  title: 'a.ts',
  save: () => Promise.resolve(ok),
})

describe('the close guard', () => {
  it('closes saved panels at once, and asks first for unsaved ones', async () => {
    const { guard: closing, asked } = guard()
    const closed: string[] = []
    const [a, b] = [panel('a', closed), panel('b', closed)]
    closing.close([a])
    expect(closed).toEqual(['a'])

    closing.mark('b', saved(true))
    expect(closing.has('b')).toBe(true)
    closing.close([b])
    expect(closed).toEqual(['a'])
    expect(asked[0]?.titles).toEqual(['a.ts'])
    asked[0]?.cancel()
    expect(closed).toEqual(['a'])
    closing.close([b])
    await asked[1]?.save()
    expect(closed).toEqual(['a', 'b'])
    expect(closing.has('b')).toBe(false)
  })

  it('keeps open a panel whose save did not go through', async () => {
    const { guard: closing, asked } = guard()
    const closed: string[] = []
    closing.mark('a', saved(false))
    closing.mark('b', saved(true))
    closing.close([panel('a', closed), panel('b', closed), panel('c', closed)])
    await asked[0]?.save()
    expect(closed).toEqual(['b', 'c'])
    expect(closing.has('a')).toBe(true)
  })

  it('lets the window close when the user saves or drops each edit, and keeps it otherwise', async () => {
    const { guard: closing, asked } = guard()
    await expect(closing.confirmAll()).resolves.toBe(true)

    closing.mark('a', saved(true))
    const dropped = closing.confirmAll()
    asked[0]?.discard()
    await expect(dropped).resolves.toBe(true)

    const kept = closing.confirmAll()
    asked[1]?.cancel()
    await expect(kept).resolves.toBe(false)

    closing.mark('b', saved(false))
    const failed = closing.confirmAll()
    await asked[2]?.save()
    await expect(failed).resolves.toBe(false)
  })
})
