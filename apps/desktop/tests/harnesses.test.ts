import { expect, it } from 'vitest'
import {
  argumentLine,
  draftLaunch,
  harnessCommand,
} from '../src/pages/workbench/model/harness-command.ts'

it('uses the shell of the engine and leaves the argument line intact', () => {
  const win = String.raw`C:\Agent Tools\codex.exe`
  const args = '--profile "code review" --model example'
  expect(harnessCommand(win, args, 'cmd')).toBe('"' + win + '" ' + args)
  expect(harnessCommand(win, args, 'PowerShell')).toBe(
    "& '" + win + "' " + args,
  )
  expect(harnessCommand('/opt/My Tools/claude', args, 'zsh')).toBe(
    "'/opt/My Tools/claude' " + args,
  )
  expect(harnessCommand('agy', '', 'bash')).toBe('agy')
})

it('keeps the argument boundaries of old settings', () => {
  expect(argumentLine(['--profile', 'my profile'], 'bash')).toBe(
    "--profile 'my profile'",
  )
  expect(argumentLine(['--profile', 'my profile'], 'cmd')).toBe(
    '--profile "my profile"',
  )
})

it('never sends extra terminal keystrokes from settings', () => {
  expect(harnessCommand('claude\r', '', 'zsh')).toBeUndefined()
  expect(harnessCommand('codex', '--profile x\ny', 'cmd')).toBeUndefined()
  expect(harnessCommand('codex', '\x1b[A', 'bash')).toBeUndefined()
  expect(harnessCommand('%TEMP%\\codex.exe', '', 'cmd')).toBeUndefined()
})

it('gives cmd.exe no quoted word that its quotes do not keep', () => {
  for (const word of ['a" & calc & "', '%USERPROFILE%', '!PATH!']) {
    expect(harnessCommand('codex', ['--profile', word], 'cmd')).toBeUndefined()
    expect(harnessCommand('codex', [word], 'cmd', 'codex')).toBeUndefined()
    expect(harnessCommand(word, '', 'cmd', 'codex')).toBeUndefined()
    expect(harnessCommand('codex', ['--profile', word], 'pwsh')).toBeDefined()
  }
  // A line of the owner is cmd text as the owner wrote it.
  expect(harnessCommand('codex', '--profile "%USERPROFILE%"', 'cmd')).toBe(
    'codex --profile "%USERPROFILE%"',
  )
})

const codexCmd = 'cmd.exe /d /s /c set KITTY_WINDOW_ID=0^&^&'

it('keeps a separator in a saved Codex word inside quotes in both shells', () => {
  expect(harnessCommand('codex', ['--a & echo INJECTED'], 'cmd', 'codex')).toBe(
    codexCmd + 'codex "--a & echo INJECTED"',
  )
})

it('keeps a separator in the Codex path inside quotes in both shells', () => {
  const program = String.raw`C:\a & echo INJECTED\codex.cmd`
  expect(harnessCommand(program, [], 'cmd', 'codex')).toBe(
    codexCmd + '"' + program + '"',
  )
})

it('quotes each cmd.exe operator in the program and saved words', () => {
  for (const operator of '&|<>^()') {
    const word = 'a' + operator + 'b'
    expect(harnessCommand(word, [word], 'CMD.EXE', 'codex')).toBe(
      codexCmd + `"${word}" "${word}"`,
    )
    expect(harnessCommand('claude', [word], 'cmd', 'claude')).toBe(
      'claude "' + word + '"',
    )
  }
})

it('keeps spaces and parentheses in the path and quotes in an edited line', () => {
  const program = String.raw`C:\Program Files (x86)\Agent Tools\codex.cmd`
  const prefix = codexCmd + `"${program}" `
  expect(harnessCommand(program, ['--name', 'a b'], 'cmd', 'codex')).toBe(
    prefix + '--name "a b"',
  )
  for (const line of [
    '--profile "R&D"',
    '-e "console.log(1)" "a & echo LEAKED"',
  ]) {
    expect(harnessCommand(program, line, 'cmd', 'codex')).toBe(prefix + line)
  }
})

// Old settings keep their arguments in words. A change of the path alone
// keeps those words and their check; only an edit of the line of arguments
// makes them shell text as the owner writes it.
it('keeps the words of old settings through an edit of the path alone', () => {
  for (const word of ['50%', '!PATH!', 'a" & calc & "']) {
    const saved = { program: '', args: ['--display', word] }
    const launch = draftLaunch(
      { program: String.raw`C:\Tools\codex.exe` },
      saved,
    )
    expect(launch).toEqual({
      program: String.raw`C:\Tools\codex.exe`,
      args: ['--display', word],
    })
    expect(harnessCommand(launch!.program, launch!.args, 'cmd')).toBeUndefined()
  }
  const saved = { program: '', args: ['--display', '50%'] }
  const edited = draftLaunch({ program: '', args: ' --display 50%% ' }, saved)
  expect(edited).toEqual({ program: '', args: '--display 50%%' })
  expect(harnessCommand('codex', edited!.args, 'cmd')).toBe(
    'codex --display 50%%',
  )
  // Clearing both fields goes back to the defaults.
  expect(draftLaunch({ program: ' ', args: '' }, saved)).toBeUndefined()
})
