import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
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
import type { listAgents } from '@/shared/api'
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
  source: SettingsSource
  settings: Settings
  startMail?: (profile: string) => void
}

export function Agents({
  engine,
  name,
  list,
  source,
  settings,
  startMail,
}: Props) {
  const client = useQueryClient()
  const programs = useQuery({
    queryKey: ['agent-programs', engine],
    queryFn: list,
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
    setEdit(undefined)
  }
  return (
    <div className="min-w-0 text-ui">
      <div className="flex items-center justify-between gap-2 px-3 py-1 text-muted-foreground">
        <span className="truncate">{name}</span>
        <IconButton
          icon={RefreshCw}
          label="Refresh agent paths"
          disabled={programs.isFetching}
          onClick={() => void programs.refetch()}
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
            {launch && (
              <span className="col-start-2 col-end-4 text-xs text-muted-foreground">
                Custom command
              </span>
            )}
          </div>
        )
      })}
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
