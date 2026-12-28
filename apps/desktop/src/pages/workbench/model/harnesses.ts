import { queryOptions, skipToken } from '@tanstack/react-query'
import type { listAgents } from '@/shared/api'
import { engineKeys } from './query-keys'

export const harnessNames: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  agy: 'Antigravity',
}

export type TerminalStart = string | { command: string; inWorkspace?: boolean }

export interface HarnessSource {
  engine: string
  name: string
  list: typeof listAgents
}

export function harnessKey(engine: string, command: string) {
  return engine + ':' + command
}

/** The agent programs that the engine `engine` finds; without `list`, nothing is read. */
export const agentProgramsQuery = (
  engine: string,
  list: typeof listAgents | undefined,
) =>
  queryOptions({
    queryKey: engineKeys.agentPrograms(engine),
    queryFn: list ?? skipToken,
    retry: false,
    gcTime: Infinity,
  })
