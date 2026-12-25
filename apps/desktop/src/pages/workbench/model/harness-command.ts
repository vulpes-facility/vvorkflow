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
  agent?: string,
) {
  const path = shellWord(program, shell)
  const invoke = powershell.test(shell) && path.startsWith("'") ? '& ' : ''
  const line = [invoke + path, argumentLine(args, shell)]
    .filter(Boolean)
    .join(' ')
  // A terminal interprets control bytes as keystrokes. Only Start sends Enter.
  if (/\p{Cc}/u.test(line)) return
  // cmd.exe does not keep ", % or ! in its quotes: the program path and each
  // quoted word of old settings have one rule. A line is cmd text as written.
  const quoted = typeof args === 'string' ? [program] : [program, ...args]
  if (cmd.test(shell) && quoted.some((word) => /["%!]/.test(word))) return
  if (agent !== 'codex') return line

  // Codex 0.178 checks KITTY_WINDOW_ID before its terminal allowlist.
  // Limit the hint to this launch and keep the shell's terminal identity.
  if (cmd.test(shell))
    return `cmd.exe /d /s /c "set KITTY_WINDOW_ID=0&&${line}"`
  if (powershell.test(shell))
    return `& { $previous = $env:KITTY_WINDOW_ID; try { $env:KITTY_WINDOW_ID = '0'; ${line} } finally { $env:KITTY_WINDOW_ID = $previous } }`
  return 'env KITTY_WINDOW_ID=0 ' + line
}
