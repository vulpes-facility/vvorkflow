import { InstructionAgent } from './instruction-agent'
import { displayPath } from '../../model/display-path'
import { useContext, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FileText } from 'lucide-react'
import { useActiveEngine } from '@/shared/lib'
import { ChangesContext, useWorktreeWatches } from '../../model/changes'
import {
  directoryQuery,
  type ExplorerRepository,
  type ExplorerSource,
} from '../../model/explorer'
import { ChoiceButton } from '../command-palette/command-palette'

export interface AgentFilesProps {
  source: ExplorerSource
  repositories: ExplorerRepository[]
  active?: string
  open: (tree: string, path: string) => void
}

/**
 * The instruction files of a worktree of the workspace: the root files and
 * the known folders of the agents, from the watched Explorer directories.
 */
export function AgentFiles({
  repositories,
  active,
  source,
  open,
}: AgentFilesProps) {
  const [choice, select] = useState<string>()
  const trees = repositories.flatMap((repo) =>
    repo.worktrees.map((tree) => ({ ...tree, project: repo.name })),
  )
  const selected =
    trees.find((t) => t.path === choice) ??
    trees.find((t) => t.path === active) ??
    trees.find((t) => t.current) ??
    trees[0]
  return (
    <div className="grid min-w-0 gap-2 px-3">
      {selected ? (
        <>
          {trees.length > 1 && (
            <ChoiceButton
              label="Agent files in"
              value={selected.path}
              choose={select}
              options={trees.map((t) => ({
                id: t.path,
                name: t.project + (t.branch ? ' (' + t.branch + ')' : ''),
                aliases: [t.path, displayPath(t.path)],
              }))}
            />
          )}
          <span className="text-xs wrap-anywhere text-muted-foreground select-text">
            {displayPath(selected.path)}
          </span>
          <Folder
            key={selected.path}
            source={source}
            tree={selected.path}
            folder=""
            open={open}
          />
        </>
      ) : (
        <span className="text-muted-foreground">No project open</span>
      )}
    </div>
  )
}

const known = new Set([
  'AGENTS.md',
  'AGENTS.override.md',
  'CLAUDE.md',
  'CLAUDE.local.md',
  'GEMINI.md',
  '.mcp.json',
  '.claude/CLAUDE.md',
  '.claude/settings.json',
  '.claude/settings.local.json',
  '.codex/config.toml',
  '.codex/hooks.json',
  '.gemini/settings.json',
  '.gemini/GEMINI.md',
  '.antigravity/mcp_config.json',
])
const folders = new Set([
  '.claude',
  '.codex',
  '.gemini',
  '.antigravity',
  '.agents',
  '.agent',
  '.claude/rules',
  '.agent/rules',
  '.agents/rules',
])

function Folder({
  source,
  tree,
  folder,
  open,
}: Pick<AgentFilesProps, 'source' | 'open'> & {
  tree: string
  folder: string
}) {
  const changes = useContext(ChangesContext)
  useWorktreeWatches(changes, folder ? [] : [tree])
  const listing = useQuery({
    ...directoryQuery(useActiveEngine(), source, changes, tree, folder),
    retry: false,
  })
  if (listing.error)
    return (
      <span role="alert" className="wrap-anywhere text-destructive">
        {listing.error.message}
      </span>
    )
  if (!listing.data) return null
  return (
    <>
      {listing.data.map(({ name, kind }) => {
        const path = folder ? folder + '/' + name : name
        if (kind === 'folder')
          return folders.has(path) ? (
            <Folder
              key={path}
              source={source}
              tree={tree}
              folder={path}
              open={open}
            />
          ) : null
        if (
          !known.has(path) &&
          !(folder.endsWith('/rules') && name.endsWith('.md'))
        )
          return null
        return (
          <button
            key={path}
            className="flex min-h-7 items-center gap-2 rounded-md px-1 text-left wrap-anywhere hover:bg-hover focus-visible:outline-ring"
            type="button"
            onClick={() => open(tree, path)}
          >
            <FileText
              aria-hidden
              className="size-icon-sm shrink-0 text-muted-foreground"
            />
            {path}
            <InstructionAgent path={path} />
          </button>
        )
      })}
    </>
  )
}
