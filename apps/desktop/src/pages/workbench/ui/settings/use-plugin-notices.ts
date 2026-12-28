import { localInventory } from '@/shared/api'
import { useEffect, useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  agentHomeQuery,
  observeRuns,
  pagerHooksQuery,
  pagerKey,
  pluginNotices,
  pluginSessionsQuery,
  pluginSummary,
  type Home,
  type Plugin,
} from '../../model/plugin-notices'
import { baseKeys, engineKeys } from '../../model/query-keys'
import type { MailSource } from '../../model/mail'
import { usePagerRuns } from '../../model/pager-runs'

// Empty lists that keep their identity from one render to the next.
const noPlugins: Plugin[] = []
const noRuns: string[] = []

export function usePluginNotices(
  engine: string,
  home?: Home,
  mail?: MailSource,
  workspace?: string,
) {
  const client = useQueryClient()
  const inventory = useQuery(agentHomeQuery(home?.list))
  const cached = home ? localInventory(client, 'local').home : undefined
  const plugins = home
    ? (inventory.data?.plugins ?? cached?.plugins ?? noPlugins)
    : noPlugins
  const checkHooks =
    home &&
    inventory.isSuccess &&
    plugins.some((p) => p.command === 'codex' && p.bundled)
  const approval = useQuery(
    pagerHooksQuery(checkHooks ? home.pagerHooks : undefined),
  )
  const hooks = !inventory.data
    ? undefined
    : approval.isError
      ? 'unavailable'
      : (approval.data ?? 'checking')
  const installed = plugins.some((p) => p.command === 'codex' && p.installed)
  const enabled = mail && workspace && inventory.isSuccess && installed
  const sessions = useQuery(
    pluginSessionsQuery(engine, workspace, enabled ? mail : undefined),
  )
  useEffect(() => {
    if (enabled)
      return mail?.subscribe(() => {
        void client.invalidateQueries({
          queryKey: engineKeys.pluginSessionsOf(engine, workspace),
        })
      })
  }, [enabled, client, engine, mail, workspace])
  const record = usePagerRuns((state) => state.record)
  const key = pagerKey(plugins)
  const at = inventory.dataUpdatedAt
  // Wait for a pending session list. An unavailable list is unknown.
  const next =
    home && inventory.isSuccess && !(enabled && sessions.isPending)
      ? observeRuns(
          record,
          key,
          at,
          enabled && !sessions.isError ? sessions.data : undefined,
        )
      : record
  useEffect(() => {
    if (next !== record) usePagerRuns.setState({ record: next })
  }, [next, record])
  // Another window saw a newer inventory. Read it again instead of
  // replacing that record with an earlier key.
  const behind =
    !!home &&
    inventory.isSuccess &&
    !!record &&
    record.key !== key &&
    at <= record.at
  useEffect(() => {
    if (behind) void client.invalidateQueries({ queryKey: baseKeys.agentHome })
  }, [behind, client])
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === usePagerRuns.persist.getOptions().name)
        void usePagerRuns.persist.rehydrate()
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])
  // The notices keep their identity while their inputs stay, so that the
  // Settings tab renders again only when they change.
  const restart = useMemo(
    () =>
      inventory.data && installed && next
        ? (next.runs?.map((id) => id.slice(0, 8)) ?? null)
        : noRuns,
    [installed, next, inventory.data],
  )
  const notices = useMemo(
    () => pluginNotices(plugins, restart, hooks),
    [plugins, restart, hooks],
  )
  const summary =
    home && inventory.error
      ? 'Pager inventory unavailable'
      : inventory.data || cached
        ? pluginSummary(plugins, notices, hooks, restart)
        : undefined
  return { notices, summary }
}

// A single check can serve both the Settings tab and its Plugins section.
// Keep the notice when idle without launching a CLI on a timer.
export function useRefreshPager(visible: boolean) {
  const client = useQueryClient()
  useEffect(() => {
    if (visible)
      void client.invalidateQueries(
        { queryKey: baseKeys.pagerHooks },
        { cancelRefetch: false },
      )
  }, [client, visible])
}
