import {
  skipToken,
  useIsFetching,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { IconButton } from '@/shared/ui'
import { harnessKey, harnessNames as names } from '../../model/harnesses'
import {
  usageAgent,
  usageFreshFor,
  type UsageSource,
} from '../../model/agent-usage'
import { AgentAllowance } from './agent-allowance'
import { AgentDetails } from './agent-details'
import { useAgentSections } from '../../model/agent-sections'
import { UserInstructions } from './user-instructions'
import type { agentHome, listAgents } from '@/shared/api'
import type { Settings } from '../../model/settings'

type Program = Awaited<ReturnType<typeof listAgents>>[number]
interface Props {
  engine: string
  name: string
  list: typeof listAgents
  home?: typeof agentHome
  openInstruction: (path: string) => void
  usage?: UsageSource
  openPlugins: () => void
  settings: Settings
}

export function Agents({
  engine,
  name,
  list,
  home,
  openInstruction,
  usage,
  openPlugins,
  settings,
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
    queryFn: home?.list ?? skipToken,
    retry: false,
  })
  const configured = (program: Program) =>
    settings.agentCommands?.[harnessKey(engine, program.command)]
  return (
    <div className="min-w-0 text-ui">
      <div className="flex items-center justify-between gap-2 px-3 py-1 text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">{name}</span>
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
        return (
          <AgentRow
            key={program.command}
            agent={program.command}
            label={label}
            engine={engine}
            name={name}
            path={path}
            custom={!!launch}
            openPlugins={home ? openPlugins : undefined}
            usage={
              path && (!launch || program.command === 'claude')
                ? usage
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
          {inventory.data.plugins.some((p) => !p.bundled) && (
            <div className="grid gap-1 border-t border-hairline px-3 py-2 text-xs text-muted-foreground">
              {inventory.data.plugins
                .filter((p) => !p.bundled)
                .map((p) => (
                  <span key={p.command}>
                    {names[p.command]} mail plugin{' '}
                    {p.conflict
                      ? 'has conflicting registrations'
                      : !p.installed
                        ? 'is not installed'
                        : !p.version
                          ? 'version is unknown'
                          : 'needs the IDE version'}
                  </span>
                ))}
              <button
                type="button"
                className="min-h-6 text-left text-foreground underline focus-visible:outline-ring"
                onClick={openPlugins}
              >
                Settings &gt; Plugins
              </button>
            </div>
          )}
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
  openPlugins,
  usage,
}: Pick<Props, 'engine' | 'name' | 'usage'> & {
  agent: string
  label: string
  path?: string | null
  custom: boolean
  openPlugins?: () => void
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
            openPlugins={openPlugins}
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
