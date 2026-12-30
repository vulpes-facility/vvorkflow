import { useContext, useRef, useState } from 'react'
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  EngineRequestError,
  type gitSource,
  type GitState,
  type GitAction,
} from '@/shared/api'
import {
  ChangesContext,
  useWorktreeWatches,
  type ChangeSource,
} from './changes'
import { PanelNoticesContext } from './notices'
import { engineKeys } from './query-keys'
import { errorText, useActiveEngine } from '@/shared/lib'

export type GitSource = typeof gitSource
export interface GitCommand {
  action: GitAction
  value: string
  expected: string
}

export function canRun(state: GitState, command: GitCommand) {
  const { action, value, expected } = command
  if (expected !== state.revision || !value.trim()) return false
  switch (action) {
    case 'stage':
      return state.changes.some((c) => c.path === value && c.working)
    case 'unstage':
      return state.changes.some((c) => c.path === value && c.index)
    case 'commit':
      return (
        state.changes.some((c) => c.index) &&
        !state.changes.some((c) => c.working === 'U')
      )
  }
}

/** Keep Git failures next to their actions and in this window's history. */
export function useGitProblem() {
  const { history } = useContext(PanelNoticesContext)
  const [problem, setProblem] = useState('')
  function report(message: string) {
    if (message) history?.add({ source: 'Git', message })
    setProblem(message)
  }
  return [problem, report] as const
}

/** The git state of the worktree `tree`, after its watch. */
export const gitStateQuery = (
  engine: string,
  source: GitSource,
  changes: ChangeSource | undefined,
  tree: string,
) =>
  queryOptions({
    queryKey: engineKeys.gitState(engine, tree),
    queryFn: async () => {
      await changes?.watch(tree)
      return source.state(tree)
    },
    retry: false,
  })

/** The commits of `tree` from `head` that `filter` chooses. */
export const historyQuery = (
  engine: string,
  source: GitSource,
  tree: string,
  head: string,
  filter: NonNullable<Parameters<GitSource['history']>[1]>,
) =>
  queryOptions({
    queryKey: engineKeys.history(engine, tree, head, filter),
    queryFn: () => source.history(tree, filter),
    retry: false,
    staleTime: Infinity,
  })

/** The files that a commit changed, from its first parent or from `compare`. */
export const commitFilesQuery = (
  engine: string,
  source: GitSource,
  tree: string,
  commit: string,
  compare: string | undefined,
) =>
  queryOptions({
    queryKey: engineKeys.commitFiles(engine, tree, commit, compare),
    queryFn: () => source.commitFiles(tree, commit, compare),
    retry: false,
    staleTime: Infinity,
  })

/** The patch of a file in the working tree, or in the index with `staged`. */
export const patchQuery = (
  engine: string,
  source: GitSource,
  tree: string,
  path: string,
  staged: boolean,
) =>
  queryOptions({
    queryKey: engineKeys.patch(engine, tree, path, staged),
    queryFn: () => source.patch(tree, path, staged),
    retry: false,
    gcTime: 0,
  })

/**
 * The two sides of the review of a file for `comparison`: `working` for
 * the index and the working tree, `staged` for `HEAD` and the index, two
 * commits as `a..b`, or one commit and its first parent. A review of the
 * working tree or of the index reads again after a change, and shows the
 * patch when a side is not text, is too large, or has the same text.
 */
export function reviewQuery(
  engine: string,
  source: GitSource,
  changes: ChangeSource | undefined,
  tree: string,
  path: string,
  comparison: string,
) {
  const pair = comparison.split('..')
  const working = comparison === 'working'
  const staged = comparison === 'staged'
  const live = working || staged
  const refs = working
    ? ['index', 'disk']
    : staged
      ? ['HEAD', 'index']
      : pair.length === 2
        ? pair
        : [comparison + '^', comparison]
  return queryOptions({
    queryKey: live
      ? engineKeys.review(engine, tree, path, comparison)
      : engineKeys.commitReview(engine, tree, path, comparison),
    retry: false,
    gcTime: 0,
    queryFn: async () => {
      if (live) await changes?.watch(tree)
      const sides = await Promise.all(
        refs.map((ref) => source.snapshot(tree, path, ref)),
      ).catch(async (reason: unknown) => {
        if (
          live &&
          reason instanceof EngineRequestError &&
          (reason.code === 'notText' || reason.code === 'tooLarge')
        ) {
          const { patch } = await source.patch(tree, path, staged)
          if (patch) return { patch }
        }
        throw reason
      })
      if ('patch' in sides) return sides
      const [before, after] = sides
      if (!before && !after)
        throw new Error('This file is absent from both revisions.')
      if (live && before?.text === after?.text) {
        const { patch } = await source.patch(tree, path, staged)
        if (patch) return { patch }
      }
      return { before, after }
    },
  })
}

export function useSourceControl(
  source: GitSource,
  tree: string,
  dirty: (tree: string, path: string) => boolean,
) {
  const changes = useContext(ChangesContext)
  useWorktreeWatches(changes, [tree])
  const client = useQueryClient()
  const engine = useActiveEngine()
  const git = useQuery(gitStateQuery(engine, source, changes, tree))
  const [problem, setProblem] = useGitProblem()
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  async function run(command: GitCommand) {
    if (pending.current || !git.data || !canRun(git.data, command)) return false
    const { action, value, expected } = command
    if (action === 'stage' && dirty(tree, value)) {
      setProblem('Save the file before staging its changes.')
      return false
    }
    pending.current = true
    setBusy(true)
    setProblem('')
    return Promise.resolve()
      .then(() => source.update(tree, action, value, expected))
      .then(
        () => true,
        (reason: unknown) => {
          setProblem(errorText(reason))
          return false
        },
      )
      .finally(async () => {
        await client.invalidateQueries({
          queryKey: engineKeys.git(engine, tree),
        })
        pending.current = false
        setBusy(false)
      })
  }
  return { git, run, busy, problem }
}
