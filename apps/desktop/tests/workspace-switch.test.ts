import { describe, expect, it } from 'vitest'
import type { Workspace } from '@/shared/api'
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
    ...steps,
  })
  /** Shows `target` with a new request, and lets each answer go. */
  async function open(target: Workspace, continues = false) {
    const showing = switcher.show(target, continues, switcher.next())
    await core.answerAll()
    return showing
  }
  return { switcher, calls, shown, open }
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
})
