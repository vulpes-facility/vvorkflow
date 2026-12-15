import { invoke } from '@tauri-apps/api/core'
import { z } from 'zod'

const inventory = z.object({
  files: z.array(z.string()),
  plugins: z.array(
    z.object({
      command: z.enum(['claude', 'codex', 'agy']),
      installed: z.string().nullable(),
      bundled: z.string(),
      marketplace: z.enum(['vvorkflow', 'vulpes', 'both']).nullish(),
      action: z.string().nullable(),
    }),
  ),
})

export const agentHome = {
  list: async () => inventory.parse(await invoke('agent_home')),
  read: async (label: string) =>
    z.string().parse(await invoke('read_agent_instruction', { label })),
}
