import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PROGRESS_DELAY,
  SwitchProgress,
  workspaceName,
  type Switching,
} from '../src/pages/workbench/model/switch-progress'

describe('the progress of the switches of a window', () => {
  let shown: (Switching | undefined)[]
  let progress: SwitchProgress

  beforeEach(() => {
    vi.useFakeTimers()
    shown = []
    progress = new SwitchProgress((switching) => void shown.push(switching))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows a switch only after it runs for 300 ms, and stops at its end', () => {
    const end = progress.start('atlas-api')
    vi.advanceTimersByTime(PROGRESS_DELAY - 1)
    expect(shown).toEqual([])
    vi.advanceTimersByTime(1)
    expect(shown).toEqual([
      { name: 'atlas-api', since: expect.any(Number) as number },
    ])

    end()
    expect(shown.at(-1)).toBeUndefined()
    expect(shown).toHaveLength(2)
  })

  it('shows nothing for a fast switch', () => {
    progress.start('atlas-api')()
    vi.advanceTimersByTime(PROGRESS_DELAY * 2)
    expect(shown).toEqual([])
  })

  it('gives a newer switch its own 300 ms, and ignores the end of the older one', () => {
    const older = progress.start('atlas-api')
    vi.advanceTimersByTime(200)
    progress.start('vvorkflow')
    older()
    vi.advanceTimersByTime(200)
    expect(shown).toEqual([])
    vi.advanceTimersByTime(100)
    expect(shown.map((each) => each?.name)).toEqual(['vvorkflow'])
  })

  it('shows a newer switch at once when it replaces a shown one', () => {
    const older = progress.start('atlas-api')
    vi.advanceTimersByTime(PROGRESS_DELAY)
    const newer = progress.start('vvorkflow')
    older()
    expect(shown.map((each) => each?.name)).toEqual(['atlas-api', 'vvorkflow'])

    newer()
    vi.advanceTimersByTime(PROGRESS_DELAY)
    expect(shown.map((each) => each?.name)).toEqual([
      'atlas-api',
      'vvorkflow',
      undefined,
    ])
  })

  it('stops a shown switch and a waiting one at a request that is not a switch', () => {
    progress.start('atlas-api')
    vi.advanceTimersByTime(PROGRESS_DELAY)
    progress.stop()
    progress.start('vvorkflow')
    vi.advanceTimersByTime(100)
    progress.stop()
    vi.advanceTimersByTime(PROGRESS_DELAY)
    expect(shown.map((each) => each?.name)).toEqual(['atlas-api', undefined])
  })
})

describe('the name of the workspace of a path', () => {
  it('is the name of the workspace file without the extension, or of the folder', () => {
    expect(workspaceName('/code/vvorkflow.vvorkflow-workspace')).toBe(
      'vvorkflow',
    )
    expect(workspaceName('C:\\code\\atlas-api')).toBe('atlas-api')
    expect(workspaceName('~/code/atlas-api/')).toBe('atlas-api')
    expect(workspaceName('/')).toBe('/')
  })
})
