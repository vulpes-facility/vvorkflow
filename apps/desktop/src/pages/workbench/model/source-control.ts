import { useContext, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { gitSource, GitState, GitAction } from '@/shared/api'
import { ChangesContext } from './changes'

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
    case 'createBranch':
      return !state.branches.includes(value)
    case 'switchBranch':
      return value !== state.branch && state.branches.includes(value)
  }
}

export function useSourceControl(
  source: GitSource,
  tree: string,
  dirty: (tree: string, path?: string) => boolean,
) {
  const changes = useContext(ChangesContext)
  const client = useQueryClient()
  const git = useQuery({
    queryKey: ['git', tree, 'state'],
    queryFn: async () => {
      await changes?.watch(tree)
      return source.state(tree)
    },
    retry: false,
  })
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  async function run(command: GitCommand) {
    if (pending.current || !git.data || !canRun(git.data, command)) return false
    const { action, value, expected } = command
    if (action === 'stage' && dirty(tree, value)) {
      setProblem('Save the file before staging its changes.')
      return false
    }
    if (
      (action === 'createBranch' || action === 'switchBranch') &&
      dirty(tree)
    ) {
      setProblem(
        'Save the edited files in this worktree before changing branches.',
      )
      return false
    }
    pending.current = true
    setBusy(true)
    setProblem('')
    try {
      await source.update(tree, action, value, expected)
      return true
    } catch (reason) {
      setProblem(reason instanceof Error ? reason.message : String(reason))
      return false
    } finally {
      await client.invalidateQueries({ queryKey: ['git', tree] })
      pending.current = false
      setBusy(false)
    }
  }
  return { git, run, busy, problem }
}
