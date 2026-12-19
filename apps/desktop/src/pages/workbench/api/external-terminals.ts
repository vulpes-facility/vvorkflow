import { useQuery } from '@tanstack/react-query'
import { useCallback } from 'react'
import {
  hello,
  isTauri,
  listExternalTerminals,
  openExternalTerminal,
} from '@/shared/api'
import type { TerminalFolder } from './engine-terminals'

/**
 * The terminal apps of the computer, which the app core reads from the
 * operating system, and the action that opens a folder in the external
 * terminal (`docs/architecture.md`, "Tools", "External terminal"). With no
 * folder, the action opens the folder of a new terminal, or the projects
 * root. Outside Tauri, no apps and no action.
 */
export function useExternalTerminals(folder: TerminalFolder) {
  const available = isTauri()
  const apps = useQuery({
    queryKey: ['external-terminals'],
    queryFn: listExternalTerminals,
    enabled: available,
  }).data
  const root = useQuery({
    queryKey: ['engine', 'hello'],
    queryFn: hello,
    enabled: available,
    staleTime: Infinity,
  }).data?.root
  const open = useCallback(
    (named?: string) =>
      void (async () => {
        const target = named ?? (await folder().catch(() => undefined)) ?? root
        if (target) await openExternalTerminal(target)
      })().catch(() => {}),
    [folder, root],
  )
  return available ? { apps, open } : { apps: undefined, open: undefined }
}
