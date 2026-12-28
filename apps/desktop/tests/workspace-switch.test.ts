import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Workspace } from '@/shared/api'
import type { Switching } from '../src/pages/workbench/model/switch-progress'
import {
  WorkspaceSwitch,
  type SwitchSteps,
} from '../src/pages/workbench/model/workspace-switch'

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

const workspace = (key: string, version = '1') =>
  ({
    key,
    name: key,
    file: `/code/${key}.vvorkflow-workspace`,
    version,
    projects: [`/code/${key}`],
    settings: {},
  }) as Workspace

/**
 * The claims of the app core, by the rule of `claim` in `workbenches.rs`:
 * the app core takes a claim when the request comes, and its answer waits
 * until the test lets it go.
 */
function appCore() {
  const owned = new Map<string, string[]>()
  const focused: string[] = []
  const answers: (() => void)[] = []
  const ownerOf = (window: string, key: string) =>
    [...owned].find(([id, keys]) => id !== window && keys.includes(key))?.[0]
  const claim =
    (window: string) => (key: string | null, continues: readonly string[]) => {
      let answer: string[] | undefined = []
      const other = key === null ? undefined : ownerOf(window, key)
      if (key === null) owned.set(window, [])
      else if (other) {
        focused.push(other)
        answer = undefined
      } else {
        answer = [...new Set(continues)].filter(
          (each) => each !== key && !ownerOf(window, each),
        )
        owned.set(window, [key, ...answer])
      }
      return new Promise<string[] | undefined>((resolve) =>
        answers.push(() => resolve(answer)),
      )
    }
  /** Lets the answers go, the oldest first, until none waits. */
  async function answerAll() {
    for (;;) {
      await flush()
      const next = answers.shift()
      if (!next) return
      next()
    }
  }
  return { owned, focused, claim, answerAll }
}

/** A window on the app core, which records its steps. */
function windowOf(
  core: ReturnType<typeof appCore>,
  label: string,
  steps: Partial<SwitchSteps> = {},
) {
  const calls: string[] = []
  const shown: string[] = []
  const switcher = new WorkspaceSwitch({
    resume: async () => undefined,
    continued: () => {},
    sessionProblem: () => {},
    open: async (project) => {
      calls.push(`open ${project}`)
      return undefined
    },
    tabs: async () => {
      calls.push('tabs')
      return undefined
    },
    sessions: async () => {
      calls.push('sessions')
      return []
    },
    flush: async () => {
      calls.push('flush')
      return true
    },
    claim: (key, continues) => {
      calls.push(`claim ${key}`)
      return core.claim(label)(key, continues)
    },
    show: ({ workspace }) => void shown.push(workspace.key),
    watch: () => () => {},
    changed: () => {},
    // The window shows no workspace.
    leave: () => void shown.push(''),
    progress: () => {},
    afterPaint: (run) => run(),
    ...steps,
  })
  /** Shows `target` with a request, a new one by default, and lets each answer go. */
  async function open(
    target: Workspace,
    continues = false,
    request = switcher.next(),
  ) {
    const showing = switcher.show(target, continues, request)
    await core.answerAll()
    return showing
  }
  return { switcher, calls, shown, open }
}

/** A promise that the test settles. */
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

/** Each window shows a workspace that no other window shows, and owns it. */
function expectEachOwnsWhatItShows(
  core: ReturnType<typeof appCore>,
  windows: Record<string, ReturnType<typeof windowOf>>,
) {
  const showing = Object.entries(windows).flatMap(([label, window]) => {
    const key = window.shown.at(-1)
    return key ? [[label, key] as const] : []
  })
  expect(new Set(showing.map(([, key]) => key)).size).toBe(showing.length)
  for (const [label, key] of showing)
    expect(core.owned.get(label)).toContain(key)
}

describe('the switch of the workspace of a window', () => {
  it('keeps the claim of the newest switch when an older one gets its answer late', async () => {
    const core = appCore()
    const main = windowOf(core, 'main')
    await main.open(workspace('a'))

    // From A to B, and to C before the app core answers the claim of B.
    const toB = main.switcher.show(workspace('b'), false, main.switcher.next())
    await flush()
    const toC = main.switcher.show(workspace('c'), false, main.switcher.next())
    await flush()
    await core.answerAll()

    expect([await toB, await toC]).toEqual([false, true])
    expect(main.shown).toEqual(['a', 'c'])
    expect(core.owned.get('main')).toEqual(['c'])
    // So no other window can take C.
    const other = windowOf(core, 'workbench-1')
    expect(await other.open(workspace('c'))).toBe(false)
    expect(core.focused).toEqual(['main'])
  })

  it('gives the focus to the window that owns the workspace before any other step', async () => {
    const core = appCore()
    const main = windowOf(core, 'main')
    await main.open(workspace('b'))

    // A step after the claim would fail.
    const other = windowOf(core, 'workbench-1', {
      sessions: () => Promise.reject(new Error('The engine stopped.')),
    })
    const opened = other.open(workspace('b'))

    await expect(opened).resolves.toBe(false)
    expect(other.calls).toEqual(['claim b'])
    expect(other.shown).toEqual([])
    expect(core.focused).toEqual(['main'])
  })

  it('owns the workspace that it shows and the target while the switch runs', async () => {
    const core = appCore()
    const main = windowOf(core, 'main')
    await main.open(workspace('a'))

    const toB = main.switcher.show(workspace('b'), false, main.switcher.next())
    await flush()
    expect(core.owned.get('main')).toEqual(['b', 'a'])
    await core.answerAll()

    expect(await toB).toBe(true)
    expect(core.owned.get('main')).toEqual(['b'])
  })

  it('gives the claim back to the workspace that it shows when a switch fails', async () => {
    const core = appCore()
    let fail = false
    const main = windowOf(core, 'main', {
      flush: async () => !fail,
    })
    await main.open(workspace('a'))

    fail = true
    expect(await main.open(workspace('b'))).toBe(false)

    expect(main.shown).toEqual(['a'])
    expect(core.owned.get('main')).toEqual(['a'])
  })

  it('watches the workspace file once for each key, and reads it again after a write of the window', async () => {
    const core = appCore()
    const watches: string[] = []
    let reads = 0
    const main = windowOf(core, 'main', {
      watch: (key) => {
        watches.push(`watch ${key}`)
        return () => void watches.push(`stop ${key}`)
      },
      changed: () => {
        reads += 1
      },
    })

    await main.open(workspace('a', '1'))
    // The window writes A, which gets a new version.
    await main.open(workspace('a', '2'), true)
    await main.open(workspace('b'))
    // An earlier engine has no watch of the workspace file.
    await main.open({ ...workspace('c'), version: undefined })
    main.switcher.close()

    expect(watches).toEqual(['watch a', 'stop a', 'watch b', 'stop b'])
    expect(reads).toBe(1)
  })

  for (const mode of ['opens A again', 'cannot read the next workspace']) {
    it(`keeps the workspace that it shows until the final claim answers, when the window ${mode}`, async () => {
      const core = appCore()
      const gate = deferred()
      const claim = core.claim('main')
      let paused = false
      const main = windowOf(core, 'main', {
        // The app core takes the claim of B with no other workspace, and its
        // answer waits.
        claim: async (key, kept) => {
          const answer = await claim(key, kept)
          if (key === 'b' && !kept.length) {
            paused = true
            await gate.promise
          }
          return answer
        },
      })
      const other = windowOf(core, 'other')
      await main.open(workspace('a'))
      await other.open(workspace('d'))

      const toB = main.switcher.show(
        workspace('b'),
        false,
        main.switcher.next(),
      )
      await core.answerAll()
      expect(paused).toBe(true)
      // A new request: A again, or a workspace whose `workspace.open` fails.
      const request = main.switcher.next()
      const again =
        mode === 'opens A again'
          ? main.switcher.show(workspace('a'), false, request)
          : undefined
      await core.answerAll()
      await other.open(workspace('a'))
      gate.resolve()
      await core.answerAll()
      await Promise.all([toB, again])

      expectEachOwnsWhatItShows(core, { main, other })
    })
  }

  it('shows no workspace when the app core refuses the one that it shows', async () => {
    const core = appCore()
    const gate = deferred()
    let holding = false
    const main = windowOf(core, 'main', {
      flush: async () => {
        if (!holding) return true
        await gate.promise
        return false
      },
    })
    const other = windowOf(core, 'other')
    await main.open(workspace('a'))

    holding = true
    const toB = main.switcher.show(workspace('b'), false, main.switcher.next())
    await core.answerAll()
    // Outside the switches of the window, the app core lets A go, and the
    // other window takes it.
    core.owned.set('main', ['b'])
    await other.open(workspace('a'))
    // The switch to B fails, and the window gives its claim back to A.
    gate.resolve()
    await core.answerAll()

    expect(await toB).toBe(false)
    expect(main.shown.at(-1)).toBe('')
    expect(core.owned.get('main')).toEqual([])
    expect(core.focused).toContain('other')
    expectEachOwnsWhatItShows(core, { main, other })
  })
})

describe('the progress of a switch of the workspace of a window', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  /**
   * A window whose app core answers at once and whose projects open when
   * the test lets them, with the progress that it shows.
   */
  function slowWindow(flush = async () => true) {
    vi.useFakeTimers()
    let gate = deferred()
    const progress: (string | undefined)[] = []
    const shown: string[] = []
    const switcher = new WorkspaceSwitch({
      resume: async () => undefined,
      continued: () => {},
      sessionProblem: () => {},
      open: async () => {
        await gate.promise
        return undefined
      },
      tabs: async () => undefined,
      sessions: async () => [],
      flush,
      claim: async (_key, continues) => [...continues],
      show: ({ workspace }) => void shown.push(workspace.key),
      watch: () => () => {},
      changed: () => {},
      leave: () => {},
      progress: (switching?: Switching) => void progress.push(switching?.name),
      afterPaint: (run) => run(),
    })
    /** Starts a switch to `key`, whose projects wait for `open`. */
    function start(key: string) {
      gate = deferred()
      const request = switcher.next(key)
      const opening = gate
      return {
        request,
        showing: switcher.show(workspace(key), false, request),
        open: async () => {
          opening.resolve()
          await vi.advanceTimersByTimeAsync(0)
        },
      }
    }
    return { switcher, progress, shown, start }
  }

  it('shows a slow switch after 300 ms, until the window shows its workspace', async () => {
    const window = slowWindow()
    const toB = window.start('b')
    await vi.advanceTimersByTimeAsync(299)
    expect(window.progress).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(window.progress).toEqual(['b'])

    await toB.open()
    expect(await toB.showing).toBe(true)
    expect(window.shown).toEqual(['b'])
    expect(window.progress).toEqual(['b', undefined])
  })

  it('shows nothing for a switch that ends within 300 ms', async () => {
    const window = slowWindow()
    const toB = window.start('b')
    await vi.advanceTimersByTimeAsync(200)
    await toB.open()
    await vi.advanceTimersByTimeAsync(1000)

    expect(await toB.showing).toBe(true)
    expect(window.progress).toEqual([])
  })

  it('stops at a failure, and at a newer request that is not a switch', async () => {
    let fail = true
    const window = slowWindow(async () => !fail)
    const toB = window.start('b')
    await vi.advanceTimersByTimeAsync(300)
    await toB.open()
    expect(await toB.showing).toBe(false)
    expect(window.progress).toEqual(['b', undefined])

    // A write of the settings replaces a switch that runs.
    fail = false
    window.start('c')
    await vi.advanceTimersByTimeAsync(300)
    window.switcher.next()
    await vi.advanceTimersByTimeAsync(300)
    expect(window.progress).toEqual(['b', undefined, 'c', undefined])
  })

  it('shows a newer switch at once in the place of a shown one, and the end of the older one changes nothing', async () => {
    const window = slowWindow()
    const toB = window.start('b')
    await vi.advanceTimersByTimeAsync(300)
    const toC = window.start('c')
    expect(window.progress).toEqual(['b', 'c'])

    window.switcher.end(toB.request)
    await toB.open()
    expect(await toB.showing).toBe(false)
    expect(window.progress).toEqual(['b', 'c'])

    await toC.open()
    expect(await toC.showing).toBe(true)
    expect(window.shown).toEqual(['c'])
    expect(window.progress).toEqual(['b', 'c', undefined])
  })
})

describe('the phase marks of a switch of the workspace', () => {
  const marks = () =>
    performance
      .getEntriesByType('mark')
      .filter(({ name }) => name.startsWith('workspace switch: '))
      .map(({ name }) => name.slice('workspace switch: '.length))

  it('marks each phase of a switch in its order, the first paint last', async () => {
    performance.clearMarks()
    const main = windowOf(appCore(), 'main')
    const request = main.switcher.next('a')
    await main.open(workspace('a'), false, request)
    expect(marks()).toEqual([
      'start',
      'read',
      'claim',
      'open',
      'flush',
      'show',
      'render',
    ])
  })

  it('leaves the marks of a newer switch to it, also at a late paint of the older one', async () => {
    performance.clearMarks()
    const paints: (() => void)[] = []
    const main = windowOf(appCore(), 'main', {
      afterPaint: (run) => void paints.push(run),
    })
    await main.open(workspace('a'), false, main.switcher.next('a'))
    main.switcher.next('b')
    paints.shift()?.()
    expect(marks()).toEqual(['start'])
  })

  it('marks nothing for a request that is not a switch, such as a write of the settings', async () => {
    performance.clearMarks()
    const main = windowOf(appCore(), 'main')
    await main.open(workspace('a'), true, main.switcher.next())
    expect(marks()).toEqual([])
  })
})
