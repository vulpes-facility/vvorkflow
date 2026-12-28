import {
  partialMatchKey,
  useIsFetching,
  useQuery,
  useQueryClient,
  type Query,
} from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { IconButton } from '@/shared/ui'
import { errorText } from '@/shared/lib'
import { localInventory, type agentHome, type listAgents } from '@/shared/api'
import {
  agentProgramsQuery,
  harnessKey,
  harnessNames as names,
} from '../../model/harnesses'
import { usageReader, type UsageSource } from '../../model/agent-usage'
import { agentHomeQuery } from '../../model/plugin-notices'
import { baseKeys, engineKeys } from '../../model/query-keys'
import type { Settings } from '../../model/settings'
import { SideBarSection } from '../side-bar/side-bar-section'
import { AgentAllowance } from './agent-allowance'
import { AgentFiles, type AgentFilesProps } from './agent-files'
import { UserInstructions } from './user-instructions'

interface Props {
  engine: string
  name: string
  list: typeof listAgents
  /** The user folders of the local engine. A remote engine has none. */
  home?: typeof agentHome
  usage?: UsageSource
  settings: Settings
  openInstruction: (path: string) => void
  /** The instruction files of the workspace, when a workspace is open. */
  workspace?: AgentFilesProps
}

/**
 * The queries of the Agents view on the engine `engine`, which its Refresh
 * reads again: with the inventory of the base on the local engine.
 */
function refreshed(engine: string, local: boolean) {
  return [
    engineKeys.agentPrograms(engine),
    engineKeys.agentUsage(engine),
    ...(local ? [baseKeys.agentHome] : []),
  ]
}

/**
 * The Agents view (docs/architecture/workbench.md, "Agents"): the allowance
 * of each agent and its freshness, and the instruction files that the agents
 * read, in the sections Allowance, Workspace and User.
 */
export function Agents({
  engine,
  name,
  list,
  home,
  usage,
  settings,
  openInstruction,
  workspace,
}: Props) {
  const cached = localInventory(useQueryClient(), home ? engine : undefined)
  const programs = useQuery(agentProgramsQuery(engine, list))
  const inventory = useQuery(agentHomeQuery(home?.list))
  const files = inventory.data?.files ?? cached.home?.files
  const shown = programs.data ?? cached.programs
  return (
    <div className="min-w-0 text-ui">
      <SideBarSection title="Allowance">
        {programs.error && (
          <p role="alert" className="px-3 wrap-anywhere text-destructive">
            {programs.error.message}
          </p>
        )}
        <ul aria-label="Agents">
          {shown?.map(({ command, path }) => {
            const launch = settings.agentCommands?.[harnessKey(engine, command)]
            const found = !!(launch || path)
            return (
              <AgentAllowance
                key={command}
                engine={engine}
                name={name}
                agent={command}
                label={names[command] ?? command}
                found={found}
                // The engine reads a report only for the default command,
                // and the Claude Code status line for any command.
                usage={
                  programs.isSuccess &&
                  found &&
                  (!launch || command === 'claude')
                    ? usage
                    : undefined
                }
              />
            )
          })}
        </ul>
      </SideBarSection>
      <SideBarSection title="Workspace">
        {workspace ? (
          <AgentFiles {...workspace} />
        ) : (
          <p className="px-3 text-muted-foreground">No workspace open</p>
        )}
      </SideBarSection>
      <SideBarSection title="User">
        {!home ? (
          // The user folders of a remote engine are on another computer.
          <p className="px-3 text-muted-foreground">
            Only the local engine shows user instructions
          </p>
        ) : (
          <>
            {files ? (
              <UserInstructions
                files={files}
                open={
                  inventory.isSuccess && !inventory.isFetching
                    ? openInstruction
                    : undefined
                }
              />
            ) : (
              inventory.isPending && (
                <p role="status" className="px-3 text-muted-foreground">
                  Reading user instructions…
                </p>
              )
            )}
            {inventory.error && (
              <p role="alert" className="px-3 wrap-anywhere text-destructive">
                {errorText(inventory.error)}
              </p>
            )}
          </>
        )}
      </SideBarSection>
    </div>
  )
}

/** The Refresh of the Agents view, in the header of the side bar. */
export function AgentsRefresh({
  engine,
  local,
  usage,
}: {
  engine: string
  /** Whether the engine is the local engine, whose view shows the inventory of the base. */
  local: boolean
  usage?: UsageSource
}) {
  const client = useQueryClient()
  const keys = refreshed(engine, local)
  const matches = ({ queryKey }: Pick<Query, 'queryKey'>) =>
    keys.some((key) => partialMatchKey(queryKey, key))
  const fetching = useIsFetching({ predicate: matches })
  const refresh = () => {
    // The engine reads only installed, default providers. Their rows
    // have active queries. A folded section waits until it opens.
    const pull = (['codex', 'agy'] as const).flatMap((agent) => {
      const query = client.getQueryCache().find({
        queryKey: engineKeys.agentUsageOf(engine, agent),
        type: 'active',
      })
      return query && usage ? [{ query, agent, usage }] : []
    })
    void client.invalidateQueries({
      predicate: (query) =>
        matches(query) && !pull.some((entry) => entry.query === query),
    })
    for (const entry of pull) {
      // The row renders a fetch error with the previous report.
      void client
        .fetchQuery({
          queryKey: entry.query.queryKey,
          queryFn: usageReader(entry.usage, entry.agent, true),
          staleTime: 0,
          retry: false,
        })
        .catch(() => {})
    }
  }
  return (
    <IconButton
      icon={RefreshCw}
      label="Refresh Agents"
      disabled={fetching > 0}
      onClick={refresh}
    />
  )
}
