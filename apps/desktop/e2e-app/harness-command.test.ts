import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { harnessCommand } from '../src/pages/workbench/model/harness-command.ts'

const shells =
  process.platform === 'win32'
    ? ['cmd', 'Windows PowerShell', 'PowerShell']
    : ['sh', 'bash']

for (const shell of shells) {
  test(`Start preserves the shell's KITTY_WINDOW_ID in ${shell}`, () => {
    const args = '-p "process.env.KITTY_WINDOW_ID"'
    const script = harnessCommand(process.execPath, args, shell)
    assert.ok(script)
    const cmd = shell === 'cmd'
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
    for (const id of [undefined, 'parent']) {
      const result = spawnSync(executable, flags, {
        env: { ...process.env, KITTY_WINDOW_ID: id },
        windowsVerbatimArguments: cmd,
        encoding: 'utf8',
        // Cold starts of Windows PowerShell can take longer than 15 s on CI.
        timeout: process.platform === 'win32' ? 60_000 : 15_000,
      })
      assert.equal(result.status, 0, result.error?.message ?? result.stderr)
      assert.equal(result.stdout.trim(), String(id))
    }
  })
}
