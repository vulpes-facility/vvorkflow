import { queryOptions, useQuery } from '@tanstack/react-query'
import { useCallback } from 'react'
import {
  isTauri,
  listExternalTerminals,
  openExternalTerminal,
} from '@/shared/api'
import type { TerminalFolder } from './engine-terminals'
import { baseKeys } from '../model/query-keys'

/** The terminal apps of the computer, which the app core reads from the system. */
const externalTerminalsQuery = queryOptions({
  queryKey: baseKeys.externalTerminals,
  queryFn: listExternalTerminals,
})

/**
 * The terminal apps of the computer, which the app core reads from the
 * operating system, and the action that opens a folder in the external
 * terminal (`docs/architecture.md`, "Tools", "External terminal"). With no
 * folder, the action opens the folder of a new terminal, or the projects
 * root. Outside Tauri, no apps and no action.
 */
export function useExternalTerminals(folder: TerminalFolder) {
  const available = isTauri()
  const apps = useQuery({ ...externalTerminalsQuery, enabled: available }).data
  const open = useCallback(
    (named?: string, path?: string) =>
      void (async () => {
        const worktree = named ?? (await folder().catch(() => undefined))
        await openExternalTerminal(worktree, path)
      })().catch(() => {}),
    [folder],
  )
  return available ? { apps, open } : { apps: undefined, open: undefined }
}
