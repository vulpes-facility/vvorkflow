import { invoke } from '@tauri-apps/api/core'
import { z } from 'zod'

export const inventory = z.object({
  files: z.array(z.string()),
  plugins: z.array(
    z.object({
      command: z.enum(['claude', 'codex', 'agy']),
      installed: z.boolean(),
      version: z.string().nullable(),
      reference: z.string(),
      bundled: z.boolean(),
      legacy: z.boolean(),
      conflict: z.boolean(),
    }),
  ),
})

const statusLine = z.object({
  path: z.string(),
  command: z.string(),
  passthrough: z.string(),
  state: z.enum(['managed', 'custom', 'off']),
})

const pagerHooks = z.enum([
  'approved',
  'unapproved',
  'disabled',
  'incomplete',
  'unavailable',
  'timeout',
  'noProgram',
])

export const agentHome = {
  pagerHooks: async () => pagerHooks.parse(await invoke('pager_hooks')),
  statusLine: async (enabled?: boolean) =>
    statusLine.parse(
      await invoke('claude_status_line', { enabled: enabled ?? null }),
    ),
  checkInstall: async (command: string) => {
    z.null().parse(await invoke('check_mail_plugin', { command }))
  },
  list: async () => inventory.parse(await invoke('agent_home')),
  read: async (label: string) =>
    z.string().parse(await invoke('read_agent_instruction', { label })),
}
