import { z } from 'zod'
import { command } from './engine'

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
  pagerHooks: () => command('pager_hooks', {}, pagerHooks),
  statusLine: (enabled?: boolean) =>
    command('claude_status_line', { enabled: enabled ?? null }, statusLine),
  checkInstall: async (harness: string) => {
    await command('check_mail_plugin', { command: harness }, z.null())
  },
  list: () => command('agent_home', {}, inventory),
  read: (label: string) =>
    command('read_agent_instruction', { label }, z.string()),
}
