import { queryOptions, skipToken } from '@tanstack/react-query'
import type { agentHome } from '@/shared/api'
import { counted } from '@/shared/lib'
import { harnessNames } from './harnesses'
import type { MailSource } from './mail'
import { baseKeys, engineKeys } from './query-keys'

export type Home = typeof agentHome
export type Plugin = Awaited<ReturnType<Home['list']>>['plugins'][number]
export type PluginNotices = Partial<Record<Plugin['command'], string>>

type Hooks = Awaited<ReturnType<Home['pagerHooks']>> | 'checking' | undefined

/** The agents, plugins and user instructions of the base; without `list`, nothing is read. */
export const agentHomeQuery = (list: Home['list'] | undefined) =>
  queryOptions({
    queryKey: baseKeys.agentHome,
    queryFn: list ?? skipToken,
    retry: false,
    gcTime: Infinity,
  })

/** The approval of the Pager hooks in Codex, which runs a CLI: it never stays in the cache. */
export const pagerHooksQuery = (check: Home['pagerHooks'] | undefined) =>
  queryOptions({
    queryKey: baseKeys.pagerHooks,
    queryFn: check ?? skipToken,
    retry: false,
    gcTime: 0,
    networkMode: 'always',
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: false,
  })

/** The Claude Code status line of the base. */
export const statusLineQuery = (home: Home) =>
  queryOptions({
    queryKey: baseKeys.statusLine,
    queryFn: () => home.statusLine(),
    retry: false,
  })

/** The text of a user instruction file of the base. */
export const instructionQuery = (path: string, read: Home['read']) =>
  queryOptions({
    queryKey: baseKeys.instruction(path),
    queryFn: () => read(path),
    retry: false,
    gcTime: 0,
  })

/**
 * The Pager runs of Codex on the engine `engine` in `workspace`, for the
 * restart notice of its plugin; without `mail`, nothing is read.
 */
export const pluginSessionsQuery = (
  engine: string,
  workspace: string | undefined,
  mail: MailSource | undefined,
) =>
  queryOptions({
    queryKey: engineKeys.pluginSessionsOf(engine, workspace),
    queryFn: mail
      ? async () => {
          const { runs } = await mail.read()
          return runs
            .filter((run) => !run.remote && run.agent === 'codex')
            .map((run) => run.id)
        }
      : skipToken,
    retry: false,
    gcTime: 0,
  })

function approvalNotice(hooks: Hooks) {
  if (hooks === undefined || hooks === 'approved') return
  if (hooks === 'checking') return 'Checking Pager hooks in Codex.'
  const reason = {
    unapproved: 'Pager needs hook approval.',
    disabled: 'A Pager hook is disabled.',
    incomplete: 'Codex did not list all seven Pager hooks exactly once.',
    unavailable: 'Codex hooks/list did not return a usable approval status.',
    timeout: 'The Codex hooks/list request timed out.',
    noProgram: 'Cannot find the Codex executable.',
  }[hooks]
  return (
    reason +
    ' Open /hooks in Codex and review, enable and approve the seven vpager hooks for Pager notifications.'
  )
}

export function pluginNotices(
  plugins: Plugin[],
  restart: string[] | null,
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
      if (!restart)
        parts.push(
          'Cannot tell which sessions were running when Pager changed. The local session list is unavailable. Restart the Codex sessions that you opened before the change.',
        )
      else if (restart.length)
        parts.push(
          'Restart sessions ' +
            restart.join(', ') +
            '. They were running when Pager changed, and the engine does not report the plugin version that a session loaded.',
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
  restart: string[] | null,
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
      counted(count, 'agent') +
      (approval ? '. ' + approval : '')
    )
  if (approval) return approval
  if (!restart) return 'Cannot tell which Codex sessions need a restart'
  if (restart.length)
    return (
      'Restart ' +
      counted(restart.length, 'Codex session') +
      ' after the Pager change'
    )
  if (Object.keys(notices).length) return 'Pager status needs verification'
}

/** The Codex runs that may still use the Pager from before its last change. */
export interface PagerRuns {
  /** The registration and the version of Pager in Codex. */
  key: string
  /** The time of the inventory that showed this key. */
  at: number
  /** The runs to restart, or null when the session list was unavailable. */
  runs: string[] | null
}

export function pagerKey(plugins: Plugin[]) {
  const codex = plugins.find((p) => p.command === 'codex')
  return codex?.installed
    ? JSON.stringify([
        codex.bundled,
        codex.legacy,
        codex.conflict,
        codex.version,
      ])
    : ''
}

// The engine does not report the Pager version that a run loaded. When the
// key changes, every run that is alive at that moment may use the earlier
// Pager. Without a record, the first session list sets this baseline. A run
// leaves the record when it ends and never comes back. Only a newer inventory
// can replace the key, so that all windows keep the same record.
export function observeRuns(
  record: PagerRuns | undefined,
  key: string,
  at: number,
  alive: string[] | undefined,
): PagerRuns | undefined {
  if (!record) return alive && { key, at, runs: alive }
  if (record.key !== key && at > record.at)
    return { key, at, runs: alive ?? null }
  if (record.key !== key || !alive) return record
  if (!record.runs) return { ...record, runs: alive }
  const runs = record.runs.filter((id) => alive.includes(id))
  return runs.length < record.runs.length ? { ...record, runs } : record
}
