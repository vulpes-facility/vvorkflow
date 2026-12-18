import type { agentHome } from '@/shared/api'
import { harnessNames } from './harnesses'

export type Home = typeof agentHome
export type Plugin = Awaited<ReturnType<Home['list']>>['plugins'][number]
export type PluginNotices = Partial<Record<Plugin['command'], string>>

type Hooks = Awaited<ReturnType<Home['pagerHooks']>> | 'checking'

function approvalNotice(hooks: Hooks) {
  if (hooks === 'approved') return
  if (hooks === 'checking') return 'Checking Pager hooks in Codex.'
  const reason = {
    unapproved: 'Pager needs hook approval.',
    disabled: 'A Pager hook is disabled.',
    incomplete: 'Codex did not list all six Pager hooks exactly once.',
    unavailable: 'Codex hooks/list did not return a usable approval status.',
    timeout: 'The Codex hooks/list request timed out.',
    noProgram: 'Cannot find the Codex executable.',
  }[hooks]
  return (
    reason +
    ' Open /hooks in Codex and review, enable and approve the six vpager hooks for mail notifications.'
  )
}

export function pluginNotices(
  plugins: Plugin[],
  sessions: string[] | undefined,
  hooks: Hooks,
) {
  const notices: PluginNotices = {}
  for (const plugin of plugins) {
    const { command, installed, version, reference, bundled, conflict } = plugin
    if (!installed) continue
    const parts = []
    if (conflict) parts.push('Two registrations found. Keep one in your agent.')
    else if (!version)
      parts.push('Installed version unknown. Check the plugin manifest.')
    else if (!bundled)
      parts.push(
        'Select Use ' + reference + ' and confirm the switch in the terminal.',
      )
    if (command === 'codex') {
      const approval = bundled && approvalNotice(hooks)
      if (approval) parts.push(approval)
      if (!sessions)
        parts.push(
          'Cannot check restarts. The local session list is unavailable.',
        )
      else if (sessions.length)
        parts.push(
          'Sessions ' +
            sessions.join(', ') +
            '. The engine does not report the plugin version at startup. Restart sessions opened before the update.',
        )
    }
    if (parts.length)
      notices[command] = [
        harnessNames[command] + '.',
        'Installed ' + (version ?? 'version unknown') + '.',
        'IDE Pager ' + reference + '.',
        ...parts,
      ].join(' ')
  }
  return notices
}

export function pluginSummary(
  plugins: Plugin[],
  notices: PluginNotices,
  hooks: Hooks,
) {
  const count = plugins.filter(
    (p) => p.installed && !p.bundled && !!p.version && !p.conflict,
  ).length
  const approval =
    plugins.some((p) => p.command === 'codex' && p.bundled && p.installed) &&
    approvalNotice(hooks)
  if (count)
    return (
      'Pager update needed for ' +
      count +
      (count === 1 ? ' agent' : ' agents') +
      (approval ? '. ' + approval : '')
    )
  if (approval) return approval
  if (notices.codex && plugins.find((p) => p.command === 'codex')?.bundled)
    return 'Codex session Pager versions unavailable'
  if (Object.keys(notices).length) return 'Pager status needs verification'
}
