import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { harnessCommand } from '../src/pages/workbench/model/harness-command.ts'

const shells =
  process.platform === 'win32'
    ? ['cmd', 'Windows PowerShell', 'PowerShell']
    : ['sh', 'bash']

for (const shell of shells) {
  test(`Codex gets the graphics hint only for its own invocation in ${shell}`, () => {
    const args = '-p "process.env.KITTY_WINDOW_ID"'
    const launch = harnessCommand(process.execPath, args, shell, 'codex')
    const after = harnessCommand(process.execPath, args, shell, 'claude')
    assert.ok(launch && after)
    const cmd = shell === 'cmd'
    const script = launch + (cmd ? ' & ' : '; ') + after
    const executable =
      shell === 'Windows PowerShell'
        ? 'powershell.exe'
        : shell === 'PowerShell'
          ? 'pwsh.exe'
          : shell
    const flags = cmd
      ? ['/d', '/s', '/c', '"' + script + '"']
      : process.platform === 'win32'
        ? ['-NoProfile', '-NonInteractive', '-Command', script]
        : ['-c', script]
    const result = spawnSync(executable, flags, {
      env: { ...process.env, KITTY_WINDOW_ID: 'parent' },
      windowsVerbatimArguments: cmd,
      encoding: 'utf8',
      // Cold starts of Windows PowerShell can take longer than 15 s on CI.
      timeout: process.platform === 'win32' ? 60_000 : 15_000,
    })
    assert.equal(result.status, 0, result.error?.message ?? result.stderr)
    assert.deepEqual(result.stdout.trim().split(/\r?\n/), ['0', 'parent'])
  })
}
