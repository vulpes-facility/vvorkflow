import type { listAgents } from '@/shared/api'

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
