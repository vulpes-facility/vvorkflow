import { partialMatchKey, type QueryKey } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import { baseKeys as androidBase, pcKeys } from '@/pages/android/model/queries'
import {
  baseKeys,
  engineKeys,
  fileIds,
} from '@/pages/workbench/model/query-keys'
import { enginesKey, noticesKey, settingsKey } from '@/shared/api/queries'
import { quickOpenKey } from '@/shared/lib/state/quick-open'

type Builder = (engine: string, ...rest: never[]) => QueryKey

/** The arguments of each builder after the engine, where strings do not fit. */
const samples: Record<string, unknown[]> = {
  file: [fileIds.worktree('engine', '/code/app', 'a.ts')],
  head: [fileIds.loose('token')],
  media: [fileIds.worktree('engine', '/code/app', 'a.png')],
  history: ['/code/app', 'abc', { graph: true }],
  patch: ['/code/app', 'a.ts', true],
  hello: [0],
  copy: [{ worktree: '/code/app', path: 'a.pdf' }],
}
const strings = ['/code/app', 'src', 'a.ts', 'working']

/**
 * The key of each builder for one engine. A key that names a group, such as
 * all the usage reports, has its own builder.
 */
function keysOf(builders: Record<string, Builder>, engine: string) {
  return Object.entries(builders).map(([name, build]) =>
    (build as (...args: unknown[]) => QueryKey)(
      engine,
      ...(samples[name] ?? strings.slice(0, build.length - 1)),
    ),
  )
}

function quickOpen(engine: string) {
  return [
    quickOpenKey(engine, 'engine', ['/code/app'], 'a'),
    quickOpenKey(engine, undefined, [], ''),
  ]
}

function engineKeysOf(engine: string) {
  return [
    ...keysOf(engineKeys as unknown as Record<string, Builder>, engine),
    ...keysOf(pcKeys as unknown as Record<string, Builder>, engine),
    ...quickOpen(engine),
  ]
}

const base: QueryKey[] = [
  settingsKey,
  enginesKey,
  noticesKey,
  ...Object.values({ ...baseKeys, ...androidBase }).map((key) =>
    typeof key === 'function' ? key('x') : key,
  ),
]

/** Whether an invalidation of one key reaches the other. */
function overlap(one: QueryKey, other: QueryKey) {
  return partialMatchKey(one, other) || partialMatchKey(other, one)
}

describe('the query keys', () => {
  it('never give two engines the same key, also as a prefix', () => {
    const a = engineKeysOf('remote-a')
    const b = engineKeysOf('remote-b')
    const local = engineKeysOf('local')
    for (const key of a) {
      for (const other of [...b, ...local])
        expect(overlap(key, other), JSON.stringify([key, other])).toBe(false)
    }
  })

  it('keep the base apart from each engine', () => {
    for (const key of base) {
      expect(key[0]).toBe('base')
      for (const other of engineKeysOf('local'))
        expect(overlap(key, other), JSON.stringify([key, other])).toBe(false)
    }
  })

  it('start each key of an engine with its scope', () => {
    for (const key of engineKeysOf('remote-a'))
      expect(key.slice(0, 2)).toEqual(['engine', 'remote-a'])
  })
})
