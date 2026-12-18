import { useEffect } from 'react'
import { useQuery, skipToken, useQueryClient } from '@tanstack/react-query'
import {
  pluginNotices,
  pluginSummary,
  type Home,
} from '../../model/plugin-notices'
import type { MailSource } from '../../model/mail'

export function usePluginNotices(
  home?: Home,
  mail?: MailSource,
  workspace?: string,
) {
  const client = useQueryClient()
  const inventory = useQuery({
    queryKey: ['agent-home', 'local'],
    queryFn: home?.list ?? skipToken,
    retry: false,
  })
  const plugins = home ? (inventory.data?.plugins ?? []) : []
  const enabled =
    mail &&
    workspace &&
    plugins.some((p) => p.command === 'codex' && p.installed)
  const sessions = useQuery({
    queryKey: ['plugin-sessions', workspace],
    queryFn: enabled
      ? async () => {
          const { runs } = await mail.read(workspace)
          return runs
            .filter((run) => !run.remote && run.agent === 'codex')
            .map((run) => run.id.slice(0, 8))
        }
      : skipToken,
    retry: false,
    gcTime: 0,
  })
  useEffect(() => {
    if (enabled)
      return mail?.subscribe(() => {
        void client.invalidateQueries({
          queryKey: ['plugin-sessions', workspace],
        })
      })
  }, [enabled, client, mail, workspace])
  const notices = pluginNotices(
    plugins,
    !enabled || sessions.isError ? undefined : (sessions.data ?? []),
  )
  const summary =
    home && inventory.error
      ? 'Mail plugin inventory unavailable'
      : pluginSummary(plugins, notices)
  return { notices, summary }
}
