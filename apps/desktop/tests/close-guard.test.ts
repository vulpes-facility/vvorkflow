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

/** A terminal panel of a session, which records its close. */
function terminal(id: string, session: string, closed: string[]) {
  return {
    id,
    title: 'zsh',
    params: { kind: 'terminal', sessionId: session },
    api: { close: () => closed.push(id) },
  } as unknown as IDockviewPanel
}

describe('the close guard', () => {
  it('tells each panel that the user closes, and no panel that a release takes away', () => {
    const { guard: closing } = guard()
    const recorded: string[] = []
    closing.recordClosesWith((panel) => recorded.push(panel.id))
    const closed: string[] = []
    const kept = panel('a', closed)
    const replaced = panel('b', closed)
    closing.close([kept])
    closing.release(replaced, 'preview-replaced')
    expect(closed).toEqual(['a', 'b'])
    expect(recorded).toEqual(['a'])
  })

  it('asks before it closes a terminal panel, and ends its terminal only when the user agrees', () => {
    const { guard: closing, asked } = guard()
    const ended: string[] = []
    closing.endTerminalsWith((session) => {
      ended.push(session)
    })
    const closed: string[] = []
    const shell = terminal('t', 's1', closed)

    closing.close([shell])
    expect(asked[0]).toMatchObject({ titles: [], terminals: ['zsh'] })
    asked[0]?.cancel()
    expect(closed).toEqual([])
    expect(ended).toEqual([])

    closing.close([shell])
    asked[1]?.discard()
    expect(ended).toEqual(['s1'])
    expect(closed).toEqual(['t'])
  })

  it('lets the window close with its terminals, which keep running', async () => {
    const { guard: closing, asked } = guard()
    const ended: string[] = []
    closing.endTerminalsWith((session) => {
      ended.push(session)
    })
    await expect(closing.confirmAll()).resolves.toBe(true)
    expect(asked).toEqual([])
    expect(ended).toEqual([])
  })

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

  it('tells a save whether the panel closes after it', async () => {
    const { guard: closing, asked } = guard()
    const closed: string[] = []
    const saves: boolean[] = []
    closing.mark('a', {
      title: 'Untitled-1',
      save: (after = false) => {
        saves.push(after)
        return Promise.resolve(true)
      },
    })
    await closing.save('a')
    closing.close([panel('a', closed)])
    await asked[0]?.save()
    expect(saves).toEqual([false, true])
    expect(closed).toEqual(['a'])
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

  // A file outside the worktrees has no workspace backup
  // (docs/architecture/files.md, "Files outside the worktrees").
  it('asks only about the edits that no backup keeps, and then writes the backup', async () => {
    const { guard: closing, asked } = guard()
    const backups: string[] = []
    closing.configure(
      () => {
        backups.push('backup')
        return Promise.resolve(true)
      },
      () => {},
    )
    closing.mark('kept', saved(true))
    await expect(closing.confirmAll()).resolves.toBe(true)
    expect(asked).toEqual([])
    expect(backups).toEqual(['backup'])

    closing.mark('outside', { ...saved(true), title: 'hosts', unkept: true })
    const cancelled = closing.confirmAll()
    expect(asked[0]?.titles).toEqual(['hosts'])
    asked[0]?.cancel()
    await expect(cancelled).resolves.toBe(false)
    expect(backups).toEqual(['backup'])

    const dropped = closing.confirmAll()
    asked[1]?.discard()
    await expect(dropped).resolves.toBe(true)
    expect(backups).toEqual(['backup', 'backup'])
  })
})

describe('the panes of one file', () => {
  /** An unsaved pane of the file `key`, which counts its saves. */
  const pane = (key: string, saves: string[], ok = true) => ({
    title: key,
    documentKey: key,
    save: () => {
      saves.push(key)
      return Promise.resolve(ok)
    },
  })

  it('close a pane with no question while another pane keeps its edits', () => {
    const { guard: closing, asked } = guard()
    const closed: string[] = []
    const saves: string[] = []
    closing.mark('left', pane('a.ts', saves))
    closing.mark('right', pane('a.ts', saves))
    expect(closing.hasDocument('a.ts')).toBe(true)
    closing.close([panel('left', closed)])
    expect(asked).toEqual([])
    expect(closed).toEqual(['left'])
    expect(closing.hasDocument('a.ts')).toBe(true)
  })

  it('ask once and save once for the panes of a file that close together', async () => {
    const { guard: closing, asked } = guard()
    const closed: string[] = []
    const saves: string[] = []
    closing.mark('left', pane('a.ts', saves))
    closing.mark('right', pane('a.ts', saves))
    closing.mark('other', pane('b.ts', saves, false))
    closing.close([
      panel('left', closed),
      panel('right', closed),
      panel('other', closed),
    ])
    expect(asked[0]?.titles).toEqual(['a.ts', 'b.ts'])
    await asked[0]?.save()
    expect(saves).toEqual(['a.ts', 'b.ts'])
    expect(closed).toEqual(['left', 'right'])
  })

  it('ask once for a file with two panes before the window closes', async () => {
    const { guard: closing, asked } = guard()
    const saves: string[] = []
    closing.mark('left', pane('a.ts', saves))
    closing.mark('right', pane('a.ts', saves))
    const quit = closing.confirmAll()
    expect(asked[0]?.titles).toEqual(['a.ts'])
    await asked[0]?.save()
    await expect(quit).resolves.toBe(true)
    expect(saves).toEqual(['a.ts'])
  })
})

/** The value of a promise, or `pending` when it did not settle yet. */
function settled<T>(promise: Promise<T>) {
  return Promise.race([
    promise,
    new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'))),
  ])
}

describe('the answer to each question', () => {
  it('closes a panel whose edits reached the disk while the question was open', async () => {
    const { guard: closing, asked } = guard()
    const closed: string[] = []
    closing.mark('a', saved(true))
    closing.close([panel('a', closed)])
    // A save that the user started before the close goes through.
    closing.mark('a', undefined)

    await asked[0]?.save()

    expect(closed).toEqual(['a'])
  })

  it('keeps the panel and the window after a save that throws, and tells why', async () => {
    const { guard: closing, asked } = guard()
    const errors: unknown[] = []
    closing.configure(undefined, (error) => errors.push(error))
    const closed: string[] = []
    closing.mark('a', {
      title: 'a.ts',
      save: () => Promise.reject(new Error('The disk is full.')),
    })

    closing.close([panel('a', closed)])
    await asked[0]?.save()
    const window = closing.confirmEdits()
    await asked[1]?.save()

    expect(closed).toEqual([])
    expect(await settled(window)).toBe(false)
    expect(errors).toEqual([
      new Error('The disk is full.'),
      new Error('The disk is full.'),
    ])
  })

  it('takes no answer to a question that a new one replaced', async () => {
    const { guard: closing, asked } = guard()
    const closed: string[] = []
    let saves = 0
    closing.mark('a', {
      title: 'a.ts',
      save: async () => {
        saves += 1
        return true
      },
    })
    closing.close([panel('a', closed)])
    void closing.confirmEdits()

    asked[0]?.discard()
    await asked[0]?.save()

    expect(closed).toEqual([])
    expect(saves).toBe(0)
    expect(closing.has('a')).toBe(true)
  })

  it('saves once for two answers to one question, as a double click on Save', async () => {
    const { guard: closing, asked } = guard()
    const closed: string[] = []
    let saves = 0
    closing.mark('a', {
      title: 'a.ts',
      save: async () => {
        saves += 1
        return true
      },
    })
    closing.close([panel('a', closed)])

    await Promise.all([asked[0]?.save(), asked[0]?.save()])

    expect(saves).toBe(1)
    expect(closed).toEqual(['a'])
  })

  it('cancels the open question when a new one comes, so that each gets one answer', async () => {
    const { guard: closing, asked } = guard()
    closing.mark('a', saved(true))

    const first = closing.confirmEdits()
    const second = closing.confirmEdits()

    expect(await settled(first)).toBe(false)
    asked[1]?.discard()
    expect(await settled(second)).toBe(true)
  })
})

it('keeps the terminal panel when the engine cannot end the session', async () => {
  const { guard: closing, asked } = guard()
  const closed: string[] = []
  const errors: unknown[] = []
  closing.configure(undefined, (error) => errors.push(error))
  closing.endTerminalsWith(() => Promise.reject(new Error('session busy')))
  closing.close([terminal('t', 's', closed)])
  asked[0]?.discard()
  await Promise.resolve()
  await Promise.resolve()
  expect(closed).toEqual([])
  expect(errors).toEqual([new Error('session busy')])
})

it('a session end cannot dismiss a file or close a terminal twice', () => {
  const { guard: closing } = guard()
  const closed: string[] = []
  const file = panel('draft', closed)
  const shell = terminal('tab', 'one', closed)
  closing.mark(file.id, saved(false))
  closing.release(file, 'session-ended')
  closing.release(file, 'preview-hidden')
  expect(closing.has(file.id)).toBe(true)
  closing.release(shell, 'session-ended')
  closing.release(shell, 'session-ended')
  expect(closed).toEqual(['tab'])
})
