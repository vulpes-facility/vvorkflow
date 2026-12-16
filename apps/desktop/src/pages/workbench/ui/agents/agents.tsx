import { useState } from 'react'
import { useIsFetching, useQuery, useQueryClient } from '@tanstack/react-query'
import { Play, RefreshCw, Settings2, Terminal } from 'lucide-react'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  IconButton,
  Input,
} from '@/shared/ui'
import { usageAgent, type UsageSource } from '../../model/agent-usage'
import { AgentAllowance } from './agent-allowance'
import { UserInstructions } from './user-instructions'
import type { agentHome, listAgents } from '@/shared/api'
import type { Settings, SettingsSource } from '../../model/settings'

const names: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  agy: 'Antigravity',
}
type Program = Awaited<ReturnType<typeof listAgents>>[number]
type Launch = NonNullable<Settings['agentCommands']>[string]
interface Props {
  engine: string
  name: string
  list: typeof listAgents
  home?: typeof agentHome
  usage?: UsageSource
  source: SettingsSource
  settings: Settings
  startMail?: (profile: string) => void
}

export function Agents({
  engine,
  name,
  list,
  home,
  usage,
  source,
  settings,
  startMail,
}: Props) {
  const client = useQueryClient()
  const readingUsage = useIsFetching({ queryKey: ['agent-usage', engine] })
  const programs = useQuery({
    queryKey: ['agent-programs', engine],
    queryFn: list,
    retry: false,
  })
  const inventory = useQuery({
    queryKey: ['agent-home', engine],
    queryFn: () => home!.list(),
    enabled: !!home,
    retry: false,
  })
  const [edit, setEdit] = useState<Program>()
  const key = (program: Program) => engine + ':' + program.command
  const configured = (program: Program) =>
    settings.agentCommands?.[key(program)]
  async function save(program: Program, launch?: Launch) {
    const current = client.getQueryData<Settings>(['settings']) ?? settings
    const agentCommands = { ...current.agentCommands }
    if (launch) agentCommands[key(program)] = launch
    else delete agentCommands[key(program)]
    client.setQueryData(
      ['settings'],
      await source.write({ ...current, agentCommands }),
    )
    client.removeQueries({ queryKey: ['agent-usage', engine, program.command] })
    setEdit(undefined)
  }
  return (
    <div className="min-w-0 text-ui">
      <div className="flex items-center justify-between gap-2 px-3 py-1 text-muted-foreground">
        <span className="truncate">{name}</span>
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
        const mailProfile = !launch && program.mailProfile
        return (
          <div
            key={program.command}
            className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 border-t border-hairline px-3 py-2"
          >
            <Terminal aria-hidden className="size-icon text-muted-foreground" />
            <span className="truncate font-medium">{label}</span>
            <div className="flex">
              {mailProfile && startMail && (
                <IconButton
                  label={'Start ' + label + ' with mail'}
                  icon={Play}
                  onClick={() => startMail(mailProfile)}
                />
              )}
              <IconButton
                label={'Configure ' + label}
                icon={Settings2}
                onClick={() => setEdit(program)}
              />
            </div>
            <span className="col-start-2 col-end-4 text-xs wrap-anywhere text-muted-foreground select-text">
              {launch?.program || program.path || 'Not found'}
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
              <span className="col-start-2 col-end-4 text-xs text-muted-foreground">
                Custom command
              </span>
            )}
          </div>
        )
      })}
      {home && inventory.error && (
        <p role="alert" className="px-3 wrap-anywhere text-destructive">
          {String(inventory.error)}
        </p>
      )}
      {home && inventory.data && (
        <>
          <details className="border-t border-hairline px-3 py-2">
            <summary className="min-h-7 cursor-pointer content-center font-medium focus-visible:outline-ring">
              Mail plugin
            </summary>
            <div className="grid gap-3 pt-2">
              {inventory.data.plugins.map(
                ({ command, installed, bundled, action, marketplace }) => {
                  const program = programs.data?.find(
                    (p) => p.command === command,
                  )
                  const legacy = marketplace === 'vvorkflow'
                  const verb = legacy
                    ? 'Switch'
                    : installed
                      ? 'Update'
                      : 'Install'
                  const canRun = program?.path && !configured(program)
                  return (
                    <div
                      key={command}
                      className="flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="grid gap-0.5">
                        <span>{names[command]}</span>
                        <span className="text-xs text-muted-foreground">
                          {marketplace === 'both'
                            ? 'Two installations found. Keep one in your agent.'
                            : installed
                              ? 'Detected ' + installed
                              : 'Not detected'}
                          {(legacy || marketplace === 'vulpes') && (
                            <span className="block">
                              {marketplace} marketplace
                            </span>
                          )}
                          {marketplace !== 'both' && installed !== bundled && (
                            <span className="block">Minimum {bundled}</span>
                          )}
                        </span>
                      </div>
                      {action && canRun && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!startMail}
                          aria-label={
                            verb +
                            ' ' +
                            names[command] +
                            ' mail plugin' +
                            (legacy ? ' to vulpes' : '') +
                            ' in a new terminal'
                          }
                          onClick={() => startMail?.(action)}
                        >
                          {legacy ? 'Switch to vulpes' : verb}
                        </Button>
                      )}
                    </div>
                  )
                },
              )}
              <p className="text-xs text-muted-foreground">
                {startMail
                  ? 'Runs in a new terminal using the detected program. Review hooks before starting a new session.'
                  : 'Open a workspace to install or update.'}
              </p>
            </div>
          </details>
          <UserInstructions files={inventory.data.files} read={home.read} />
        </>
      )}
      {edit && (
        <Configure
          program={edit}
          name={name}
          value={configured(edit)}
          close={() => setEdit(undefined)}
          save={(launch) => save(edit, launch)}
        />
      )}
    </div>
  )
}

function Configure({
  program,
  name,
  value,
  close,
  save,
}: {
  program: Program
  name: string
  value?: Launch
  close: () => void
  save: (launch?: Launch) => Promise<void>
}) {
  const [command, setCommand] = useState(value?.program ?? '')
  const [args, setArgs] = useState(value?.args.join('\n') ?? '')
  const [problem, report] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(reset = false) {
    setBusy(true)
    const lines = args.split('\n').filter((line) => line.length > 0)
    try {
      await save(
        reset || (!command.trim() && !lines.length)
          ? undefined
          : { program: command.trim(), args: lines },
      )
    } catch (error) {
      report(error instanceof Error ? error.message : String(error))
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close()
      }}
    >
      <DialogContent>
        <DialogTitle>Configure {names[program.command]}</DialogTitle>
        <DialogDescription>{name}</DialogDescription>
        <form
          className="grid gap-4 text-ui"
          onSubmit={(event) => {
            event.preventDefault()
            if (!busy) void submit()
          }}
        >
          <label className="grid gap-1.5">
            Executable path or command
            <Input
              placeholder={program.path ?? program.command}
              value={command}
              onChange={(event) => setCommand(event.target.value)}
            />
          </label>
          <label className="grid gap-1.5">
            Start arguments (one per line)
            <textarea
              rows={4}
              value={args}
              onChange={(event) => setArgs(event.target.value)}
              className="min-w-0 resize-y rounded-md border border-input bg-editor p-2 font-mono text-ui focus-visible:outline-ring"
            />
          </label>
          {problem && (
            <p role="alert" className="wrap-anywhere text-destructive">
              {problem}
            </p>
          )}
          <DialogFooter>
            {value && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => void submit(true)}
              >
                Reset
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={close}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
