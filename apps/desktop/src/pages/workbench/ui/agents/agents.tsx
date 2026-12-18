import { useState } from 'react'
import {
  skipToken,
  useIsFetching,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { Play, RefreshCw, Settings2 } from 'lucide-react'
import { Button, ErrorMark, IconButton } from '@/shared/ui'
import { harnessCommand } from '../../model/harness-command'
import { harnessKey, harnessNames as names } from '../../model/harnesses'
import {
  usageAgent,
  usageFreshFor,
  type UsageSource,
} from '../../model/agent-usage'
import { AgentAllowance } from './agent-allowance'
import { AgentDetails } from './agent-details'
import { useAgentSections } from '../../model/agent-sections'
import type { WorkbenchPageProps } from '../page-props'
import { UserInstructions } from './user-instructions'
import type { agentHome, listAgents } from '@/shared/api'
import type { Settings } from '../../model/settings'

type Program = Awaited<ReturnType<typeof listAgents>>[number]
type Plugin = Awaited<ReturnType<typeof agentHome.list>>['plugins'][number]

function pluginCommand({ command, installed }: Plugin) {
  return 'vv plugin ' + (installed ? 'uninstall ' : 'install ') + command
}

interface Props {
  engine: string
  shell?: string
  name: string
  list: typeof listAgents
  home?: typeof agentHome
  openInstruction: (path: string) => void
  usage?: UsageSource
  openSettings: () => void
  settings: Settings
  startTerminal?: WorkbenchPageProps['onNewTerminalWith']
}

export function Agents({
  engine,
  shell,
  name,
  list,
  home,
  openInstruction,
  usage,
  openSettings,
  settings,
  startTerminal,
}: Props) {
  const client = useQueryClient()
  const readingUsage = useIsFetching({ queryKey: ['agent-usage', engine] })
  const programs = useQuery({
    queryKey: ['agent-programs', engine],
    queryFn: list,
    retry: false,
  })
  // The shell stays open after the CLI exits. Recheck only until the
  // registration changes or the command needs more time or user input.
  const [checks, setChecks] = useState<
    Record<string, { installed: boolean; bundled: boolean; until: number }>
  >({})
  const compatibility = useMutation({
    mutationFn: (command: string) => home!.checkInstall(command),
    retry: false,
    networkMode: 'always',
  })
  const inventory = useQuery({
    queryKey: ['agent-home', engine],
    queryFn: () => home!.list(),
    enabled: !!home,
    retry: false,
    refetchInterval: ({ state }) =>
      !state.error &&
      state.data?.plugins.some(({ command, installed, bundled }) => {
        const check = checks[command]
        return (
          check?.installed === installed &&
          check.bundled === bundled &&
          Date.now() < check.until
        )
      })
        ? 2000
        : false,
  })
  const incompatible =
    compatibility.isError &&
    inventory.data?.plugins.find(
      (plugin) => plugin.command === compatibility.variables && !plugin.bundled,
    )
  const configured = (program: Program) =>
    settings.agentCommands?.[harnessKey(engine, program.command)]
  return (
    <div className="min-w-0 text-ui">
      <div className="flex items-center justify-between gap-2 px-3 py-1 text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">{name}</span>
        <IconButton
          icon={Settings2}
          label="Open harness settings"
          onClick={openSettings}
        />
        <IconButton
          icon={RefreshCw}
          className="motion-safe:disabled:[&_svg]:animate-spin"
          label="Refresh agent paths and usage"
          disabled={
            programs.isFetching || inventory.isFetching || readingUsage > 0
          }
          onClick={() => {
            void programs.refetch()
            if (home) void inventory.refetch()
            if (usage)
              void client.invalidateQueries({
                queryKey: ['agent-usage', engine],
              })
          }}
        />
      </div>
      {programs.error && (
        <p role="alert" className="px-3 wrap-anywhere text-destructive">
          {programs.error.message}
        </p>
      )}
      {programs.data?.map((program) => {
        const label = names[program.command] ?? program.command
        const launch = configured(program)
        const path =
          launch?.program || program.path || (launch && program.command)
        const line =
          path &&
          shell &&
          harnessCommand(path, launch?.args ?? '', shell, program.command)
        return (
          <AgentRow
            key={program.command}
            agent={program.command}
            label={label}
            engine={engine}
            name={name}
            path={path}
            custom={!!launch}
            usage={
              path && (!launch || program.command === 'claude')
                ? usage
                : undefined
            }
            onStart={
              line && startTerminal
                ? () => startTerminal({ command: line, inWorkspace: true })
                : undefined
            }
          />
        )
      })}
      {home && inventory.error && (
        <p role="alert" className="px-3 wrap-anywhere text-destructive">
          {String(inventory.error)}
        </p>
      )}
      {home && inventory.data && (
        <>
          <AgentDetails
            section="mail-plugin"
            label={<span className="font-medium">Mail plugin</span>}
            afterLabel={
              incompatible && (
                <ErrorMark
                  label={names[incompatible.command] + ' mail plugin warning'}
                  message={
                    compatibility.error instanceof Error
                      ? compatibility.error.message
                      : String(compatibility.error)
                  }
                />
              )
            }
            className="border-t border-hairline px-3 py-2"
          >
            <ul className="grid gap-2 pt-2 pl-4">
              {inventory.data.plugins.map((plugin) => {
                const { command, installed, version, legacy, conflict } = plugin
                const program = programs.data?.find(
                  (agent) => agent.command === command,
                )
                const action = installed ? 'Uninstall' : 'Install'
                const line = pluginCommand(plugin)
                const selected = compatibility.variables === command
                const checking = selected && compatibility.isPending
                const disabled =
                  !startTerminal ||
                  !program?.path ||
                  !!configured(program) ||
                  conflict ||
                  programs.isError ||
                  inventory.isError ||
                  programs.isFetching ||
                  inventory.isFetching
                const run = (commandLine: string) => {
                  startTerminal?.({ command: commandLine })
                  setChecks((previous) => ({
                    ...previous,
                    [command]: {
                      installed,
                      bundled: plugin.bundled,
                      until: Date.now() + 30_000,
                    },
                  }))
                }
                return (
                  <li
                    key={command}
                    className="flex flex-wrap items-center justify-between gap-1"
                  >
                    <div className="grid min-w-0 gap-0.5">
                      <span>{names[command]}</span>
                      <span className="text-xs wrap-anywhere text-muted-foreground">
                        {conflict
                          ? 'Two installations found. Keep one in your agent.'
                          : installed
                            ? (version ?? 'Installed') +
                              (legacy ? ' @vvorkflow' : '')
                            : 'Not installed'}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {installed && !plugin.bundled && !conflict && (
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label={
                            'Use ' + plugin.reference + ' for ' + names[command]
                          }
                          disabled={disabled || compatibility.isPending}
                          onClick={() =>
                            compatibility.mutate(command, {
                              onSuccess: () =>
                                run(
                                  pluginCommand({
                                    ...plugin,
                                    installed: false,
                                  }),
                                ),
                            })
                          }
                        >
                          {checking ? 'Checking…' : 'Use ' + plugin.reference}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={
                          action + ' mail plugin for ' + names[command]
                        }
                        title={line}
                        disabled={
                          disabled || (!installed && compatibility.isPending)
                        }
                        onClick={() => {
                          if (installed) run(line)
                          else
                            compatibility.mutate(command, {
                              onSuccess: () => run(line),
                            })
                        }}
                      >
                        {checking && !installed ? 'Checking…' : action}
                      </Button>
                    </div>
                  </li>
                )
              })}
            </ul>
            {!startTerminal && (
              <p className="pt-2 pl-4 text-xs text-muted-foreground">
                Open a workspace to manage plugins.
              </p>
            )}
          </AgentDetails>
          <UserInstructions
            files={inventory.data.files}
            open={openInstruction}
          />
        </>
      )}
    </div>
  )
}

function AgentRow({
  agent,
  label,
  engine,
  name,
  path,
  custom,
  usage,
  onStart,
}: Pick<Props, 'engine' | 'name' | 'usage'> & {
  agent: string
  label: string
  path?: string | null
  custom: boolean
  onStart?: () => void
}) {
  const open = useAgentSections((state) => state[agent] ?? true)
  const read =
    usage && usageAgent(agent)
      ? async () => {
          const report = await usage.read(agent)
          if (report.agent !== agent) throw new Error('Unexpected provider')
          return report
        }
      : skipToken
  const query = useQuery({
    queryKey: ['agent-usage', engine, agent],
    queryFn: read,
    enabled: open && read !== skipToken,
    staleTime: ({ state }) => usageFreshFor(state.data, state.dataUpdatedAt),
    gcTime: Infinity,
    retry: false,
  })
  return (
    <AgentDetails
      section={agent}
      label={<span className="font-medium">{label}</span>}
      className="border-t border-hairline px-3 py-2"
      actions={
        <>
          {read !== skipToken && (
            <IconButton
              icon={RefreshCw}
              label={'Refresh ' + label + ' usage'}
              className="motion-safe:disabled:[&_svg]:animate-spin"
              disabled={query.isFetching}
              onClick={() => void query.refetch({ cancelRefetch: false })}
            />
          )}
          {onStart && (
            <IconButton
              label={'Start ' + label}
              icon={Play}
              onClick={onStart}
            />
          )}
        </>
      }
    >
      <div className="grid min-w-0 gap-1 pl-4">
        <span className="text-xs wrap-anywhere text-muted-foreground select-text">
          {path || 'Not found'}
        </span>
        {read !== skipToken && (
          <AgentAllowance
            query={query}
            name={name}
            agent={agent}
            label={label}
          />
        )}
        {custom && (
          <span className="text-xs text-muted-foreground">Custom command</span>
        )}
      </div>
    </AgentDetails>
  )
}
