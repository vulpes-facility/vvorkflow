import { useState } from 'react'
import { useIsFetching, useQuery, useQueryClient } from '@tanstack/react-query'
import { Play, RefreshCw, Settings2 } from 'lucide-react'
import { Button, IconButton } from '@/shared/ui'
import {
  harnessCommand,
  harnessKey,
  harnessNames as names,
} from '../../model/harnesses'
import { usageAgent, type UsageSource } from '../../model/agent-usage'
import { AgentAllowance } from './agent-allowance'
import { AgentDetails } from './agent-details'
import type { WorkbenchPageProps } from '../page-props'
import { UserInstructions } from './user-instructions'
import type { agentHome, listAgents } from '@/shared/api'
import type { Settings } from '../../model/settings'

type Program = Awaited<ReturnType<typeof listAgents>>[number]
type Plugin = Awaited<ReturnType<typeof agentHome.list>>['plugins'][number]

function pluginCommand({ command, installed, legacy }: Plugin) {
  const id = legacy ? 'vvorkflow-mail@vvorkflow' : 'vvorkflow-mail@vulpes'
  switch (command) {
    case 'claude':
      return installed
        ? 'claude plugin uninstall ' + id + ' --keep-data'
        : 'claude plugin install vvorkflow-mail --marketplace vulpes-facility/claude-plugins'
    case 'codex':
      return installed
        ? 'codex plugin remove ' + id
        : 'codex plugin marketplace add vulpes-facility/claude-plugins && codex plugin add vvorkflow-mail@vulpes'
    case 'agy':
      return installed
        ? 'agy plugin uninstall vvorkflow-mail'
        : 'agy plugin install https://github.com/vulpes-facility/vvorkflow/tree/main/plugins/vvorkflow-mail'
  }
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
    Record<string, { installed: boolean; until: number }>
  >({})
  const inventory = useQuery({
    queryKey: ['agent-home', engine],
    queryFn: () => home!.list(),
    enabled: !!home,
    retry: false,
    refetchInterval: ({ state }) =>
      !state.error &&
      state.data?.plugins.some(({ command, installed }) => {
        const check = checks[command]
        return check?.installed === installed && Date.now() < check.until
      })
        ? 2000
        : false,
  })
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
          path && shell && harnessCommand(path, launch?.args ?? '', shell)
        return (
          <AgentDetails
            key={program.command}
            section={program.command}
            label={<span className="font-medium">{label}</span>}
            className="border-t border-hairline px-3 py-2"
            actions={
              line &&
              startTerminal && (
                <IconButton
                  label={'Start ' + label}
                  icon={Play}
                  onClick={() =>
                    startTerminal({ command: line, inWorkspace: true })
                  }
                />
              )
            }
          >
            <div className="grid min-w-0 gap-1 pl-4">
              <span className="text-xs wrap-anywhere text-muted-foreground select-text">
                {path || 'Not found'}
              </span>
              {usage &&
                !launch &&
                program.path &&
                usageAgent(program.command) && (
                  <AgentAllowance
                    source={usage}
                    engine={engine}
                    name={name}
                    agent={program.command}
                    label={label}
                  />
                )}
              {launch && (
                <span className="text-xs text-muted-foreground">
                  Custom command
                </span>
              )}
            </div>
          </AgentDetails>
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
                              (legacy ? ' · @vvorkflow' : '')
                            : 'Not installed'}
                      </span>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={action + ' mail plugin for ' + names[command]}
                      title={line}
                      disabled={
                        !startTerminal ||
                        !program?.path ||
                        !!configured(program) ||
                        conflict ||
                        programs.isError ||
                        inventory.isError ||
                        programs.isFetching ||
                        inventory.isFetching
                      }
                      onClick={() => {
                        startTerminal?.({ command: line })
                        setChecks((previous) => ({
                          ...previous,
                          [command]: { installed, until: Date.now() + 30_000 },
                        }))
                      }}
                    >
                      {action}
                    </Button>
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
