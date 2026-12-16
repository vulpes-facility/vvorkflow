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

// The engine's default shell can be on another OS. Quote the executable
// separately and leave the user's one-line shell arguments unchanged.
const cmd = /^cmd(?:\.exe)?$/i
const powershell = /^(?:pwsh|(?:windows )?powershell)(?:\.exe)?$/i

function shellWord(word: string, shell: string) {
  if (/^[a-zA-Z0-9_./:+-]+$/.test(word)) return word
  if (cmd.test(shell)) return '"' + word + '"'
  if (powershell.test(shell)) return "'" + word.replaceAll("'", "''") + "'"
  return "'" + word.replaceAll("'", "'\\''") + "'"
}

export function argumentLine(args: string | string[], shell: string) {
  return typeof args === 'string'
    ? args
    : args.map((arg) => shellWord(arg, shell)).join(' ')
}

export function harnessCommand(
  program: string,
  args: string | string[],
  shell: string,
) {
  const path = shellWord(program, shell)
  const invoke = powershell.test(shell) && path.startsWith("'") ? '& ' : ''
  const line = [invoke + path, argumentLine(args, shell)]
    .filter(Boolean)
    .join(' ')
  // A terminal interprets control bytes as keystrokes. Only Start sends Enter.
  if (/\p{Cc}/u.test(line)) return
  if (cmd.test(shell) && /["%!]/.test(program)) return
  return line
}
