/**
 * The prompt that asks Claude Code to keep an existing status line and to
 * pipe its input through `passthrough`, the command of the engine that
 * reports the usage. The command goes in as the engine gives it.
 */
export function statusLinePrompt(passthrough: string): string {
  return `/statusline Keep my status line as it is, but pipe its stdin through this command first: ${passthrough}`
}
