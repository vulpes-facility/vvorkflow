import { expect, it } from 'vitest'
import {
  argumentLine,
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
