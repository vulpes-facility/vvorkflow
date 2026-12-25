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

/** The program and the arguments of an agent in Settings > Agents. */
export interface HarnessLaunch {
  program: string
  /** One line of shell text, or the words of old settings. */
  args: string | string[]
}

/** An edit of the form: `args` stays unset until the user edits that field. */
export interface HarnessDraft {
  program: string
  args?: string
}

/**
 * The launch that Save keeps, or none for the defaults. The words of old
 * settings stay words, with their quotes and their checks, until the user
 * edits the line of arguments: only that edit makes them shell text as the
 * owner writes it.
 */
export function draftLaunch(
  draft: HarnessDraft,
  saved?: HarnessLaunch,
): HarnessLaunch | undefined {
  const program = draft.program.trim()
  const args = draft.args?.trim() ?? saved?.args ?? ''
  return program || args.length ? { program, args } : undefined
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
  if (cmd.test(shell)) {
    // The quotes of the path and of each word end the outer quotes of /c.
    // The cmd.exe of the terminal would read operators in those words.
    if (quoted.some((word) => /[&|<>^()]/.test(word))) return
    return `cmd.exe /d /s /c "set KITTY_WINDOW_ID=0&&${line}"`
  }
  if (powershell.test(shell))
    return `& { $previous = $env:KITTY_WINDOW_ID; try { $env:KITTY_WINDOW_ID = '0'; ${line} } finally { $env:KITTY_WINDOW_ID = $previous } }`
  return 'env KITTY_WINDOW_ID=0 ' + line
}
