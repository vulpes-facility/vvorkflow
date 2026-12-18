import { invoke } from '@tauri-apps/api/core'
import { z } from 'zod'

const inventory = z.object({
  files: z.array(z.string()),
  plugins: z.array(
    z.object({
      command: z.enum(['claude', 'codex', 'agy']),
      reference: z.string(),
      bundled: z.boolean(),
      installed: z.boolean(),
      version: z.string().nullable(),
      legacy: z.boolean(),
      conflict: z.boolean(),
    }),
  ),
})

export const agentHome = {
  checkInstall: (command: string) =>
    invoke<void>('check_mail_plugin', { command }),
  list: async () => inventory.parse(await invoke('agent_home')),
  read: async (label: string) =>
    z.string().parse(await invoke('read_agent_instruction', { label })),
}
