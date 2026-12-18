import type { agentHome } from '@/shared/api'
import { harnessNames } from './harnesses'

export type Home = typeof agentHome
export type Plugin = Awaited<ReturnType<Home['list']>>['plugins'][number]
export type PluginNotices = Partial<Record<Plugin['command'], string>>

export function pluginNotices(
  plugins: Plugin[],
  sessions: string[] | undefined,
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
        'IDE plugin ' + reference + '.',
        ...parts,
      ].join(' ')
  }
  return notices
}

export function pluginSummary(plugins: Plugin[], notices: PluginNotices) {
  const count = plugins.filter(
    (p) => p.installed && !p.bundled && !!p.version && !p.conflict,
  ).length
  if (count)
    return (
      'Mail plugin update needed for ' +
      count +
      (count === 1 ? ' agent' : ' agents')
    )
  if (notices.codex && plugins.find((p) => p.command === 'codex')?.bundled)
    return 'Codex session plugin versions unavailable'
  if (Object.keys(notices).length)
    return 'Mail plugin status needs verification'
}
