import { queryOptions, useQueries, useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import type { ExplorerRepository } from '../model/explorer'
import type { SettingsLayer } from '../model/settings'
import { engineKeys } from '../model/query-keys'
import {
  createDirectory,
  deleteEntry,
  EngineRequestError,
  PROJECT_SETTINGS,
  readProjectSettings,
  type ProjectSettings,
  writeFile,
  type Workspace,
  type WorkspaceSettings,
} from '@/shared/api'

/**
 * Writes the settings of a project to a worktree, over the version that the
 * last read gave. The file is there only when the project has a setting.
 */
async function writeProjectSettings(
  worktree: string,
  settings: ProjectSettings,
  version: string | undefined,
) {
  if (Object.values(settings).every((value) => value === undefined)) {
    if (version !== undefined) await deleteEntry(worktree, PROJECT_SETTINGS)
    return
  }
  const text = `${JSON.stringify(settings, null, 2)}\n`
  if (version !== undefined) {
    await writeFile(worktree, PROJECT_SETTINGS, text, version)
    return
  }
  await createDirectory(worktree, '.vvorkflow').catch((thrown: unknown) => {
    // The folder is there already.
    if (!(thrown instanceof EngineRequestError && thrown.code === 'conflict'))
      throw thrown
  })
  await writeFile(worktree, PROJECT_SETTINGS, text)
}

/** The worktree of a repository that the window works on. */
function worktreeOf(repository: ExplorerRepository): string | undefined {
  const { worktrees } = repository
  return (worktrees.find((worktree) => worktree.current) ?? worktrees[0])?.path
}

/** Whether `folder` is `worktree`, or in it. */
function inside(folder: string, worktree: string): boolean {
  return (
    folder === worktree ||
    folder.startsWith(`${worktree}/`) ||
    folder.startsWith(`${worktree}\\`)
  )
}

/**
 * The layers of the settings under the app (`docs/architecture.md`,
 * "Settings"): the current workspace, when it has a workspace file, and each
 * project of it, from `.vvorkflow/settings.json` of its worktree.
 *
 * @returns The layers for the Settings tab, and the terminal profiles of
 *   the layers for a new terminal in a folder: that of the project of the
 *   folder, then that of the workspace.
 */
/** The project settings of a worktree of the engine `engine`. */
export const projectSettingsQuery = (engine: string, worktree: string) =>
  queryOptions({
    queryKey: engineKeys.projectSettings(engine, worktree),
    queryFn: () => readProjectSettings(worktree),
  })

export function useSettingsLayers(
  engine: string,
  workspace: Workspace | undefined,
  repositories: ExplorerRepository[],
  writeSettings: ((settings: WorkspaceSettings) => Promise<void>) | undefined,
) {
  const queryClient = useQueryClient()
  const projects = useMemo(
    () =>
      repositories.flatMap((repository) => {
        const worktree = worktreeOf(repository)
        return worktree
          ? [
              {
                name: repository.name,
                worktree,
                worktrees: repository.worktrees.map((tree) => tree.path),
              },
            ]
          : []
      }),
    [repositories],
  )
  // The kept profile of each project, which stays the same object while the
  // answers do not change.
  const kept = useQueries({
    queries: projects.map(({ worktree }) =>
      projectSettingsQuery(engine, worktree),
    ),
    combine: (results) => results.map(({ data }) => data?.settings),
  })

  const workspaceProfile = workspace?.settings.terminalProfile ?? null
  async function changeProject(worktree: string, patch: ProjectSettings) {
    const now = await readProjectSettings(worktree)
    await writeProjectSettings(
      worktree,
      { ...now.raw, ...now.settings, ...patch },
      now.version,
    )
    await queryClient.invalidateQueries({
      queryKey: engineKeys.projectSettings(engine, worktree),
    })
  }
  const layers: SettingsLayer[] = [
    ...(workspace?.file && writeSettings
      ? [
          {
            id: 'workspace',
            label: `Workspace ${workspace.name}`,
            terminalProfile: workspaceProfile,
            editor: {
              editorWordWrap: workspace.settings.editorWordWrap ?? undefined,
              editorTabSize: workspace.settings.editorTabSize,
              editorWhitespace:
                workspace.settings.editorWhitespace ?? undefined,
            },
            setEditor: (patch: ProjectSettings) => writeSettings(patch),
            setTerminalProfile: (profile: string | null) =>
              writeSettings({
                terminalProfile: profile ?? undefined,
              }),
          },
        ]
      : []),
    ...projects.map(({ name, worktree, worktrees }, index) => ({
      id: `project\0${worktree}`,
      label: `Project ${name}`,
      worktrees,
      terminalProfile: kept[index]?.terminalProfile ?? null,
      editor: kept[index],
      setEditor: (patch: ProjectSettings) => changeProject(worktree, patch),
      setTerminalProfile: (profile: string | null) =>
        changeProject(worktree, { terminalProfile: profile ?? undefined }),
    })),
  ]

  const profilesFor = useCallback(
    (folder: string | undefined): (string | null)[] => {
      const index =
        folder === undefined
          ? -1
          : projects.findIndex(({ worktree }) => inside(folder, worktree))
      return [kept[index]?.terminalProfile ?? null, workspaceProfile]
    },
    [projects, kept, workspaceProfile],
  )
  return { layers, profilesFor }
}
