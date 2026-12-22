import { expect, it } from 'vitest'
import { statusLinePrompt } from '../src/pages/workbench/model/status-line.ts'

it('asks Claude Code to keep the status line and pipe its input through the command as given', () => {
  const windows = `powershell.exe -NoProfile -NonInteractive -Command "& 'C:/Program Files/vvorkflow/vvorkflow-server.exe' usage claude --passthrough"`
  expect(statusLinePrompt(windows)).toBe(
    `/statusline Keep my status line as it is, but pipe its stdin through this command first: ${windows}`,
  )
  const unix = `'/Applications/vvorkflow.app/Contents/MacOS/vvorkflow-server' usage claude --passthrough`
  expect(statusLinePrompt(unix)).toBe(
    `/statusline Keep my status line as it is, but pipe its stdin through this command first: ${unix}`,
  )
})
