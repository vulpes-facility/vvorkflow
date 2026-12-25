import { useContext, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { gitSource, GitState, GitAction } from '@/shared/api'
import { ChangesContext } from './changes'
import { PanelNoticesContext } from './notices'
import { errorText } from '@/shared/lib'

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

export function useSourceControl(
  source: GitSource,
  tree: string,
  dirty: (tree: string, path: string) => boolean,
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
        await client.invalidateQueries({ queryKey: ['git', tree] })
        pending.current = false
        setBusy(false)
      })
  }
  return { git, run, busy, problem }
}
