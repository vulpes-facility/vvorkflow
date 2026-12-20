import { useRefreshPager } from './use-plugin-notices'
import { useState } from 'react'
import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query'
import { ArrowUpCircle, CircleHelp, RefreshCw } from 'lucide-react'
import {
  Button,
  ErrorMark,
  IconButton,
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from '@/shared/ui'
import {
  harnessKey,
  harnessNames as names,
  type HarnessSource,
  type TerminalStart,
} from '../../model/harnesses'
import type { Settings } from '../../model/settings'
import type { Home, Plugin, PluginNotices } from '../../model/plugin-notices'
import { AgentDetails } from '../agents/agent-details'

function pluginCommand({ command, installed }: Plugin) {
  return 'vv plugin ' + (installed ? 'uninstall ' : 'install ') + command
}

export function PluginSettings({
  home,
  harnesses,
  settings,
  startTerminal,
  notices,
}: {
  home: Home
  harnesses: HarnessSource
  settings: Settings
  startTerminal?: (start: TerminalStart) => void
  notices: PluginNotices
}) {
  useRefreshPager(true)
  const client = useQueryClient()
  const { engine, list } = harnesses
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
    mutationFn: (command: string) => home.checkInstall(command),
    retry: false,
    networkMode: 'always',
  })
  const inventory = useQuery({
    queryKey: ['agent-home', engine],
    queryFn: home.list,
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
  const configured = (program: { command: string }) =>
    settings.agentCommands?.[harnessKey(engine, program.command)]

  return (
    <div className="min-w-0 text-ui">
      {inventory.error && (
        <p role="alert" className="wrap-anywhere text-destructive">
          {String(inventory.error)}
        </p>
      )}
      {programs.error && (
        <p role="alert" className="wrap-anywhere text-destructive">
          {String(programs.error)}
        </p>
      )}
      {inventory.data ? (
        <AgentDetails
          section="mail-plugin"
          label={<span className="font-medium">Pager</span>}
          actions={
            <IconButton
              icon={RefreshCw}
              label="Refresh plugins"
              disabled={inventory.isFetching || programs.isFetching}
              onClick={() => {
                void inventory.refetch()
                void programs.refetch()
                void client.invalidateQueries({
                  queryKey: ['claude-status-line'],
                })
                void client.invalidateQueries({ queryKey: ['pager-hooks'] })
                void client.invalidateQueries({ queryKey: ['plugin-sessions'] })
                void client.invalidateQueries({
                  queryKey: ['agent-usage', 'local', 'claude'],
                })
              }}
            />
          }
          afterLabel={
            incompatible && (
              <ErrorMark
                label={names[incompatible.command] + ' Pager warning'}
                message={
                  compatibility.error instanceof Error
                    ? compatibility.error.message
                    : String(compatibility.error)
                }
              />
            )
          }
          className="pb-4"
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
                    <div className="flex items-center gap-1">
                      <span>{names[command]}</span>
                      {notices[command] && (
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <button
                                type="button"
                                aria-label={
                                  names[command] +
                                  (!plugin.bundled && !!version && !conflict
                                    ? ' Pager update needed'
                                    : ' Pager status')
                                }
                                className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-hover focus-visible:outline-ring"
                              />
                            }
                          >
                            {!plugin.bundled && !!version && !conflict ? (
                              <ArrowUpCircle
                                aria-hidden
                                className="size-icon"
                              />
                            ) : (
                              <CircleHelp aria-hidden className="size-icon" />
                            )}
                          </TooltipTrigger>
                          <TooltipContent className="wrap-anywhere">
                            {notices[command]}
                          </TooltipContent>
                        </Tooltip>
                      )}
                    </div>
                    <span className="text-xs wrap-anywhere text-muted-foreground">
                      {conflict
                        ? 'Two installations found. Keep one in your agent.'
                        : installed
                          ? (version ?? 'Installed') +
                            (legacy ? ' (vvorkflow-mail)' : '')
                          : 'Not installed'}
                    </span>
                    <span className="text-xs wrap-anywhere text-muted-foreground">
                      {command === 'claude'
                        ? 'Usage from the Claude Code status line'
                        : command === 'codex'
                          ? 'Automatic usage from the Codex app server'
                          : 'Automatic usage from agy usage --json'}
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
                      aria-label={action + ' Pager for ' + names[command]}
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
      ) : (
        <Button
          size="sm"
          variant="outline"
          disabled={inventory.isFetching}
          onClick={() => void inventory.refetch()}
        >
          Refresh plugins
        </Button>
      )}
    </div>
  )
}
