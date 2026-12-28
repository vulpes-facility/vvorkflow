import { useEffect, useId, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleAlert, X } from 'lucide-react'
import {
  Button,
  ErrorMark,
  IconButton,
  Input,
  SettingsSwitch,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/shared/ui'
import { errorText } from '@/shared/lib'
import { engineKeys } from '../../model/query-keys'
import {
  agentCatalogQuery,
  agentProfiles,
  effortChoices,
  effortNotListed,
  modelChoices,
  modelNotListed,
  launchPolicyQuery,
  problemsAt,
  withEntry,
  withoutEntry,
  type AgentCatalog,
  type AgentLaunchPolicy,
  type AgentProfile,
  type AgentProfileName,
  type LaunchField,
  type LaunchProblem,
  type LaunchSource,
} from '../../model/agent-launches'
import type { Choice } from '../../model/commands'
import { harnessNames } from '../../model/harnesses'
import {
  ChoiceButton,
  CommandPalette,
} from '../command-palette/command-palette'

const clock = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
})

/**
 * What agents may launch through `vv ide launch` on the engine of the window
 * (`docs/architecture/workbench.md`, "Settings"). Each change goes to the
 * engine at once, and the engine alone checks it: a refusal shows at its
 * field, and the controls show the policy that the engine keeps.
 */
export function LaunchSettings({
  source,
  engine,
}: {
  source: LaunchSource
  engine: string
}) {
  const client = useQueryClient()
  const policyQuery = launchPolicyQuery(engine, source)
  const catalogQuery = agentCatalogQuery(engine, source)
  const policy = useQuery(policyQuery)
  const catalogs = useQuery(catalogQuery)
  useEffect(
    () =>
      source.subscribe(() => {
        void client.invalidateQueries({
          queryKey: engineKeys.launchPolicy(engine),
        })
        void client.invalidateQueries({
          queryKey: engineKeys.agentCatalog(engine),
        })
      }),
    [source, engine, client],
  )
  const refresh = useMutation({
    mutationFn: () => source.catalog(true),
    onSuccess: (data) => client.setQueryData(catalogQuery.queryKey, data),
    retry: false,
    networkMode: 'always',
  })
  // The policy of the last change shows until the engine answers it.
  const [pending, setPending] = useState<AgentLaunchPolicy>()
  const [problems, setProblems] = useState<LaunchProblem[]>([])
  const [failure, setFailure] = useState<string>()
  const enabledId = useId()
  const maxId = useId()
  // The count of the changes. A remote engine can answer an older change
  // after a newer one, so only the answer of the last change shows.
  const sent = useRef(0)

  /** Sends `next`, and answers whether the engine keeps it. */
  async function save(next: AgentLaunchPolicy) {
    const change = ++sent.current
    setPending(next)
    setFailure(undefined)
    return source.save(next).then(
      (answer) => {
        if (change !== sent.current) return answer.problems.length === 0
        client.setQueryData(policyQuery.queryKey, answer.policy)
        setProblems(answer.problems)
        setPending(undefined)
        return answer.problems.length === 0
      },
      (error: unknown) => {
        if (change === sent.current) {
          setFailure(errorText(error))
          setPending(undefined)
        }
        return false
      },
    )
  }

  if (policy.error)
    return (
      <div className="flex min-h-6 items-center gap-1 text-ui">
        <span className="font-medium">Agent launches</span>
        <ErrorMark
          label="Agent launches error"
          message={errorText(policy.error)}
        />
      </div>
    )
  const shown = pending ?? policy.data
  if (!shown)
    return (
      <p role="status" className="text-ui text-muted-foreground">
        Loading the launch policy…
      </p>
    )
  const catalogOf = (agent: AgentProfileName) =>
    catalogs.data?.find((catalog) => catalog.agent === agent)
  const refreshed = Math.max(
    0,
    ...(catalogs.data ?? []).map((catalog) => catalog.updatedAt ?? 0),
  )
  const refreshError = refresh.error ?? catalogs.error
  const maxProblems = problemsAt(problems, undefined, 'maxConcurrent')
  const setProfile = (name: AgentProfileName, profile: AgentProfile) =>
    save({ ...shown, profiles: { ...shown.profiles, [name]: profile } })

  return (
    <div className="grid min-w-0 gap-5 text-ui">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 gap-y-1">
        <div className="flex min-h-6 min-w-0 items-center gap-1">
          <label htmlFor={enabledId} className="font-medium">
            Agent launches
          </label>
          {failure && (
            <ErrorMark label="Agent launches error" message={failure} />
          )}
        </div>
        <SettingsSwitch
          id={enabledId}
          checked={shown.enabled}
          onCheckedChange={(enabled) => void save({ ...shown, enabled })}
        />
        <p
          id={enabledId + '-hint'}
          className="col-span-2 text-xs text-muted-foreground"
        >
          Let an agent in your terminal start a terminal with vv ide launch.
        </p>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5">
        <div className="flex min-h-6 min-w-0 items-center gap-1">
          <label htmlFor={maxId}>At most at once</label>
          <FieldProblems
            label="At most at once"
            problems={maxProblems}
            id={maxId + '-problem'}
          />
        </div>
        <ChoiceButton
          id={maxId}
          label="Launched terminals at once"
          value={String(shown.maxConcurrent)}
          choose={(value) =>
            void save({ ...shown, maxConcurrent: Number(value) })
          }
          describedBy={maxProblems.length ? maxId + '-problem' : undefined}
          options={['1', '2', '3', '4'].map((id) => ({ id, name: id }))}
        />
      </div>
      <div className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={refresh.isPending}
          onClick={() => refresh.mutate()}
        >
          Refresh models
        </Button>
        <span role="status" className="text-xs text-muted-foreground">
          {refresh.isPending
            ? 'Refreshing models…'
            : refreshed
              ? 'Last refresh ' + clock.format(refreshed)
              : catalogs.isPending
                ? 'Reading models…'
                : 'No refresh yet'}
        </span>
        {refreshError && (
          <ErrorMark
            label="Refresh models error"
            message={errorText(refreshError)}
          />
        )}
      </div>
      {agentProfiles.map((name) => (
        <AgentProfileSettings
          key={name}
          name={name}
          profile={shown.profiles[name]}
          catalog={catalogOf(name)}
          problems={problemsAt(problems, name)}
          save={(profile) => setProfile(name, profile)}
        />
      ))}
      <ProfileHeader
        title="Shell"
        hint="Let an agent start the shell of a terminal profile."
        checked={shown.profiles.shell.enabled}
        approve={(enabled) =>
          void save({
            ...shown,
            profiles: { ...shown.profiles, shell: { enabled } },
          })
        }
      />
    </div>
  )
}

/** The name of a profile and the switch that approves it. */
function ProfileHeader({
  title,
  hint,
  checked,
  approve,
  status,
}: {
  title: string
  hint: string
  checked: boolean
  approve: (enabled: boolean) => void
  status?: React.ReactNode
}) {
  const id = useId()
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-5 border-t border-hairline pt-4">
      <div className="flex min-h-6 min-w-0 flex-wrap items-center gap-x-2">
        <label htmlFor={id} className="font-medium">
          {title}
        </label>
        {status}
      </div>
      <SettingsSwitch id={id} checked={checked} onCheckedChange={approve} />
      <p id={id + '-hint'} className="sr-only">
        {hint}
      </p>
    </div>
  )
}

/** One agent profile: its switch, its models and its efforts, each with a default. */
function AgentProfileSettings({
  name,
  profile,
  catalog,
  problems,
  save,
}: {
  name: AgentProfileName
  profile: AgentProfile
  catalog?: AgentCatalog
  problems: LaunchProblem[]
  save: (profile: AgentProfile) => Promise<boolean>
}) {
  const title = harnessNames[name] ?? name
  const at = (field: LaunchField) =>
    problems.filter((problem) => problem.field === field)
  const models: Choice[] = modelChoices(catalog, profile.models).map(
    (model) => ({
      id: model.id,
      name:
        (model.label && model.label !== model.id
          ? `${model.label} (${model.id})`
          : model.id) + (model.isDefault ? ', CLI default' : ''),
      aliases: [model.id],
    }),
  )
  const efforts: Choice[] = effortChoices(catalog, profile.efforts).map(
    (effort) => ({ id: effort, name: effort }),
  )
  const status = catalog?.error ? (
    <ErrorMark
      label={`${title} models warning`}
      message={`The last refresh failed, so the choices are those of the refresh before. ${catalog.error}`}
    />
  ) : catalog && !catalog.cliVersion ? (
    <span className="text-xs text-muted-foreground">Not found</span>
  ) : catalog?.cliVersion ? (
    <span className="truncate text-xs text-muted-foreground">
      {catalog.cliVersion}
    </span>
  ) : undefined
  return (
    <section aria-label={title} className="grid min-w-0 gap-3">
      <ProfileHeader
        title={title}
        hint={`Let an agent start ${title} with the models and the efforts below.`}
        checked={profile.enabled}
        approve={(enabled) => void save({ ...profile, enabled })}
        status={status}
      />
      <ListField
        label="Models"
        what="model"
        entries={profile.models}
        choices={models}
        problems={at('models')}
        mark={(id) =>
          modelNotListed(catalog, id) && (
            <NotListed program={title} what="model" />
          )
        }
        add={(id) => save(withEntry(profile, 'models', id))}
        remove={(id) => void save(withoutEntry(profile, 'models', id))}
      />
      <DefaultField
        label="Default model"
        value={profile.defaultModel ?? ''}
        entries={profile.models}
        problems={at('defaultModel')}
        choose={(id) => save({ ...profile, defaultModel: id || null })}
      />
      <ListField
        label="Efforts"
        what="effort"
        entries={profile.efforts}
        choices={efforts}
        problems={at('efforts')}
        mark={(effort) =>
          effortNotListed(catalog, effort) && (
            <NotListed program={title} what="effort" />
          )
        }
        add={(effort) => save(withEntry(profile, 'efforts', effort))}
        remove={(effort) => void save(withoutEntry(profile, 'efforts', effort))}
      />
      <DefaultField
        label="Default effort"
        value={profile.defaultEffort ?? ''}
        entries={profile.efforts}
        problems={at('defaultEffort')}
        choose={(id) => save({ ...profile, defaultEffort: id || null })}
      />
    </section>
  )
}

/** The refusal of the engine at a field: a warning icon with its message. */
function FieldProblems({
  label,
  problems,
  id,
}: {
  label: string
  problems: LaunchProblem[]
  id: string
}) {
  if (!problems.length) return null
  return (
    <ErrorMark
      label={label + ' error'}
      message={problems.map((problem) => problem.message).join(' ')}
      messageId={id}
    />
  )
}

/** A mark on an allowed model that the last current read of the program did not list. */
function NotListed({ program, what }: { program: string; what: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- The keyboard reaches the hint of the tooltip (SC 1.4.13).
            tabIndex={0}
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
        }
      >
        <CircleAlert className="size-icon-sm" strokeWidth={1.75} aria-hidden />
        <span className="sr-only">Not listed by CLI</span>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start">
        Not listed by CLI: the last refresh of {program} did not list this{' '}
        {what}.
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * An allowed list: its entries, each with Remove, a picker over the choices
 * of the catalog, and an entry by hand, which the engine checks.
 */
function ListField({
  label,
  what,
  entries,
  choices,
  problems,
  mark,
  add,
  remove,
}: {
  label: string
  what: string
  entries: string[]
  choices: Choice[]
  problems: LaunchProblem[]
  mark?: (entry: string) => React.ReactNode
  /** Adds an entry, and answers whether the engine keeps it. */
  add: (entry: string) => Promise<boolean>
  remove: (entry: string) => void
}) {
  const id = useId()
  const [typed, setTyped] = useState('')
  const [picking, setPicking] = useState(false)
  const problemId = id + '-problem'
  return (
    <div className="grid min-w-0 gap-2 pl-3">
      <div className="flex min-h-6 items-center gap-1">
        <span id={id}>{label}</span>
        <FieldProblems label={label} problems={problems} id={problemId} />
      </div>
      {entries.length ? (
        <ul aria-labelledby={id} className="flex min-w-0 flex-wrap gap-1">
          {entries.map((entry) => (
            <li
              key={entry}
              className="flex h-6 min-w-0 items-center rounded-md border border-hairline pl-2 font-mono text-xs"
            >
              <span className="truncate">{entry}</span>
              {mark?.(entry)}
              <IconButton
                icon={X}
                label={`Remove ${what} ${entry}`}
                onClick={() => remove(entry)}
              />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">None</p>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-haspopup="dialog"
          aria-expanded={picking}
          disabled={!choices.length}
          onClick={() => setPicking(true)}
        >
          Add {what}…
        </Button>
        <CommandPalette
          source={
            picking
              ? {
                  choices: {
                    label: `Add ${what}`,
                    value: '',
                    options: choices,
                    choose: (entry) => void add(entry),
                  },
                }
              : undefined
          }
          onClose={() => setPicking(false)}
        />
        <form
          className="flex min-w-0 flex-1 basis-48 items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            const entry = typed.trim()
            if (!entry) return
            void add(entry).then((kept) => {
              if (kept) setTyped('')
            })
          }}
        >
          <Input
            aria-label={`${label}: ${what} by hand`}
            className="h-7 font-mono"
            placeholder={what === 'model' ? 'Model ID' : 'Effort'}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            value={typed}
            // A refused entry stays in the field.
            aria-invalid={(problems.length > 0 && typed !== '') || undefined}
            aria-describedby={problems.length ? problemId : undefined}
            onChange={(event) => setTyped(event.target.value)}
          />
          <Button type="submit" variant="outline" size="sm">
            Add
          </Button>
        </form>
      </div>
    </div>
  )
}

/** The default of a list, or none, which leaves the choice to the program. */
function DefaultField({
  label,
  value,
  entries,
  problems,
  choose,
}: {
  label: string
  value: string
  entries: string[]
  problems: LaunchProblem[]
  choose: (id: string) => Promise<boolean>
}) {
  const id = useId()
  const problemId = id + '-problem'
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 pl-3">
      <div className="flex min-h-6 min-w-0 items-center gap-1">
        <label htmlFor={id}>{label}</label>
        <FieldProblems label={label} problems={problems} id={problemId} />
      </div>
      <ChoiceButton
        id={id}
        label={label}
        value={value}
        choose={(next) => void choose(next)}
        describedBy={problems.length ? problemId : undefined}
        className="max-w-48"
        options={[
          { id: '', name: 'CLI default' },
          ...entries.map((entry) => ({ id: entry, name: entry })),
          ...(value && !entries.includes(value)
            ? [{ id: value, name: value }]
            : []),
        ]}
      />
    </div>
  )
}
